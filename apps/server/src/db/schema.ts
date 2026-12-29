import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

// 1. CalDAV Accounts (encrypted credentials at rest)
export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    serverUrl: text('server_url').notNull(),
    principalUrl: text('principal_url').notNull(),
    calendarHomeUrl: text('calendar_home_url').notNull(),
    username: text('username').notNull(),
    encryptedPassword: text('encrypted_password').notNull(),
    passwordIv: text('password_iv').notNull(),
    passwordTag: text('password_tag').notNull(),
    defaultTimezone: text('default_timezone').notNull().default('UTC'),
    lastSyncAt: integer('last_sync_at'),
    lastSyncStatus: text('last_sync_status', { enum: ['idle', 'syncing', 'ok', 'error'] })
      .notNull()
      .default('idle'),
    lastSyncError: text('last_sync_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    serverUserIdx: uniqueIndex('accounts_server_user_idx').on(t.serverUrl, t.username),
  }),
);

// 2. Backend HttpOnly Sessions (only SHA-256 hash stored)
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    userTimezone: text('user_timezone').notNull().default('UTC'),
    defaultView: text('default_view', { enum: ['day', 'week', 'month'] })
      .notNull()
      .default('week'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  (t) => ({
    tokenHashIdx: uniqueIndex('sessions_token_hash_idx').on(t.tokenHash),
    accountIdx: index('sessions_account_idx').on(t.accountId),
  }),
);

// 3. Discovered CalDAV Calendars
export const calendars = sqliteTable(
  'calendars',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    href: text('href').notNull(),
    displayName: text('display_name').notNull(),
    description: text('description'),
    color: text('color').notNull().default('#3b82f6'),
    timezone: text('timezone'),
    supportsVevent: integer('supports_vevent', { mode: 'boolean' }).notNull().default(true),
    supportsVtodo: integer('supports_vtodo', { mode: 'boolean' }).notNull().default(false),
    readOnly: integer('read_only', { mode: 'boolean' }).notNull().default(false),
    visible: integer('visible', { mode: 'boolean' }).notNull().default(true),
    ctag: text('ctag'),
    syncToken: text('sync_token'),
    lastSyncedAt: integer('last_synced_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    accountHrefIdx: uniqueIndex('calendars_account_href_idx').on(t.accountId, t.href),
  }),
);

// 4. Lossless Raw .ics Object Store (1 row = 1 CalDAV .ics resource)
export const calendarObjects = sqliteTable(
  'calendar_objects',
  {
    id: text('id').primaryKey(),
    calendarId: text('calendar_id')
      .notNull()
      .references(() => calendars.id, { onDelete: 'cascade' }),
    uid: text('uid').notNull(),
    href: text('href').notNull(),
    etag: text('etag'),
    componentType: text('component_type', { enum: ['VEVENT', 'VTODO'] }).notNull(),
    rawIcs: text('raw_ics').notNull(),
    contentSha256: text('content_sha256').notNull(),
    syncStatus: text('sync_status', {
      enum: ['synced', 'pending_create', 'pending_update', 'pending_delete', 'conflict'],
    })
      .notNull()
      .default('synced'),
    conflictRemoteEtag: text('conflict_remote_etag'),
    conflictRemoteIcs: text('conflict_remote_ics'),
    conflictDetectedAt: integer('conflict_detected_at'),
    lastSyncError: text('last_sync_error'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    calHrefIdx: uniqueIndex('cal_objects_cal_href_idx').on(t.calendarId, t.href),
    calUidIdx: index('cal_objects_cal_uid_idx').on(t.calendarId, t.uid),
    syncStatusIdx: index('cal_objects_sync_status_idx').on(t.syncStatus),
  }),
);

// 5. Indexed VEVENT Projection (Master events + RECURRENCE-ID overrides)
export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    objectId: text('object_id')
      .notNull()
      .references(() => calendarObjects.id, { onDelete: 'cascade' }),
    calendarId: text('calendar_id')
      .notNull()
      .references(() => calendars.id, { onDelete: 'cascade' }),
    uid: text('uid').notNull(),
    recurrenceId: text('recurrence_id'),
    isMaster: integer('is_master', { mode: 'boolean' }).notNull().default(true),
    summary: text('summary').notNull().default(''),
    description: text('description'),
    location: text('location'),
    status: text('status'),
    isAllDay: integer('is_all_day', { mode: 'boolean' }).notNull().default(false),
    timezone: text('timezone'),
    startAtUtc: integer('start_at_utc').notNull(),
    endAtUtc: integer('end_at_utc').notNull(),
    dtstartRaw: text('dtstart_raw').notNull(),
    dtendRaw: text('dtend_raw').notNull(),
    rrule: text('rrule'),
    exdatesJson: text('exdates_json'),
    recurrenceUntilUtc: integer('recurrence_until_utc'),
    hasRecurrence: integer('has_recurrence', { mode: 'boolean' }).notNull().default(false),
    linkedTodoUid: text('linked_todo_uid'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    calRangeIdx: index('events_cal_range_idx').on(t.calendarId, t.startAtUtc, t.endAtUtc),
    calRecurrenceIdx: index('events_cal_recurrence_idx').on(
      t.calendarId,
      t.hasRecurrence,
      t.recurrenceUntilUtc,
    ),
    objectIdx: index('events_object_idx').on(t.objectId),
    uidIdx: index('events_uid_idx').on(t.calendarId, t.uid),
  }),
);

// 6. Indexed VTODO Projection (Tasks & Time-Blocking)
export const todos = sqliteTable(
  'todos',
  {
    id: text('id').primaryKey(),
    objectId: text('object_id')
      .notNull()
      .references(() => calendarObjects.id, { onDelete: 'cascade' }),
    calendarId: text('calendar_id')
      .notNull()
      .references(() => calendars.id, { onDelete: 'cascade' }),
    uid: text('uid').notNull(),
    summary: text('summary').notNull().default(''),
    description: text('description'),
    status: text('status', {
      enum: ['NEEDS-ACTION', 'IN-PROCESS', 'COMPLETED', 'CANCELLED'],
    })
      .notNull()
      .default('NEEDS-ACTION'),
    priority: integer('priority').notNull().default(0),
    percentComplete: integer('percent_complete').notNull().default(0),
    dueAtUtc: integer('due_at_utc'),
    dtstartUtc: integer('dtstart_utc'),
    completedAtUtc: integer('completed_at_utc'),
    estimatedMinutes: integer('estimated_minutes').default(30),
    categoriesJson: text('categories_json'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    objectUniqueIdx: uniqueIndex('todos_object_unique_idx').on(t.objectId),
    calStatusIdx: index('todos_cal_status_idx').on(t.calendarId, t.status, t.dueAtUtc),
  }),
);

export type AccountRow = typeof accounts.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type CalendarRow = typeof calendars.$inferSelect;
export type CalendarObjectRow = typeof calendarObjects.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type TodoRow = typeof todos.$inferSelect;
