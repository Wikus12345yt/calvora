# Phase 1 — Architecture, Data Model & API Specification

This document defines the architectural foundation for **Calvora** before implementation begins in Phase 2.

---

## 1. Monorepo Directory Structure (`pnpm` workspaces)

```text
calvora/
├── apps/
│   ├── server/                              # Node.js + Hono + SQLite + CalDAV Engine
│   │   ├── src/
│   │   │   ├── index.ts                     # Server entrypoint & graceful shutdown
│   │   │   ├── app.ts                       # Hono app wiring, CORS/CSRF, static serving
│   │   │   ├── config/
│   │   │   │   └── env.ts                   # Zod-validated env config (APP_SECRET, DB_PATH, PORT)
│   │   │   ├── db/
│   │   │   │   ├── client.ts                # better-sqlite3 + WAL pragma + Drizzle instance
│   │   │   │   ├── schema.ts                # Drizzle SQLite tables & indexes
│   │   │   │   └── migrations/              # Drizzle Kit SQL migrations
│   │   │   ├── crypto/
│   │   │   │   └── credentials.ts           # HKDF key derivation + AES-256-GCM encrypt/decrypt
│   │   │   ├── caldav/
│   │   │   │   ├── client.ts                # Typed HTTP/XML CalDAV client (PROPFIND/REPORT/PUT/DELETE)
│   │   │   │   ├── xml-parser.ts            # Strict WebDAV/CalDAV multistatus XML parser
│   │   │   │   ├── xml-builder.ts           # Typed XML request builders (propfind, sync-collection, multiget)
│   │   │   │   ├── discovery.ts             # .well-known -> principal -> calendar-home-set discovery
│   │   │   │   ├── errors.ts                # CaldavAuthError, CaldavPreconditionError (412), etc.
│   │   │   │   └── types.ts                 # Raw CalDAV protocol types
│   │   │   ├── ics/
│   │   │   │   ├── parser.ts                # ical.js wrapper: extract indexed fields from raw .ics
│   │   │   │   ├── mutator.ts               # Lossless .ics patcher (preserves X-*, VALARM, VTIMEZONE)
│   │   │   │   ├── recurrence.ts            # RRULE + EXDATE + RECURRENCE-ID occurrence expander
│   │   │   │   └── __tests__/               # Unit tests for lossless round-trip & RRULE/EXDATE
│   │   │   ├── services/
│   │   │   │   ├── auth.service.ts          # Login, CalDAV verification, HttpOnly session management
│   │   │   │   ├── sync.service.ts          # Incremental sync engine (sync-token / ctag+etag / multiget)
│   │   │   │   ├── calendar.service.ts      # Calendar list, visibility, color updates
│   │   │   │   ├── event.service.ts         # Range queries, optimistic writes, ETag conflict handling
│   │   │   │   └── todo.service.ts          # VTODO CRUD & time-blocking orchestration
│   │   │   ├── middleware/
│   │   │   │   └── session.ts               # HttpOnly cookie session verification & account injection
│   │   │   └── routes/
│   │   │       ├── auth.routes.ts           # /api/auth/*
│   │   │       ├── calendars.routes.ts      # /api/calendars/* & /api/sync
│   │   │       ├── events.routes.ts         # /api/events/*
│   │   │       ├── todos.routes.ts          # /api/todos/*
│   │   │       ├── conflicts.routes.ts      # /api/conflicts/*
│   │   │       └── health.routes.ts         # /api/health
│   │   ├── drizzle.config.ts
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── vitest.config.ts
│   │
│   └── web/                                 # React + Vite + Tailwind + TanStack Query
│       ├── src/
│       │   ├── main.tsx
│       │   ├── App.tsx
│       │   ├── api/
│       │   │   ├── client.ts                # Typed fetch wrapper (credentials: include)
│       │   │   ├── queries.ts               # TanStack Query keys & fetchers
│       │   │   └── mutations.ts             # Optimistic UI mutations & rollback handlers
│       │   ├── components/
│       │   │   ├── layout/                  # AppShell, TopBar, CalendarSidebar
│       │   │   ├── auth/                    # CalDAV connection / login form
│       │   │   ├── calendar/                # WeekGrid, DayGrid, MonthGrid, EventPill, TimeNowLine
│       │   │   ├── event-modal/             # Create/Edit VEVENT modal (RRULE, timezone, recurrence scope)
│       │   │   ├── todos/                   # VTODO sidebar, task editor, draggable task item
│       │   │   └── conflicts/               # 412 ETag conflict resolution dialog
│       │   ├── hooks/
│       │   │   ├── useKeyboardShortcuts.ts  # N, T, D, W, M shortcuts
│       │   │   └── useTimeGridDnD.ts        # Drag-and-drop & VTODO time-blocking logic
│       │   └── lib/
│       │       └── datetime.ts              # Local timezone formatting & grid geometry helpers
│       ├── index.html
│       ├── package.json
│       ├── tailwind.config.ts
│       ├── tsconfig.json
│       └── vite.config.ts
│
├── packages/
│   └── shared/                              # Single source of truth for Zod schemas & DTOs
│       ├── src/
│       │   ├── index.ts
│       │   ├── schemas/
│       │   │   ├── auth.ts                  # ConnectRequestSchema, SessionResponseSchema
│       │   │   ├── calendar.ts              # CalendarDtoSchema, UpdateCalendarSchema
│       │   │   ├── event.ts                 # EventOccurrenceSchema, Create/Update/DeleteEventSchema
│       │   │   ├── todo.ts                  # TodoDtoSchema, Create/UpdateTodoSchema, TimeBlockSchema
│       │   │   ├── sync.ts                  # SyncStatusSchema, ConflictDtoSchema, ResolveConflictSchema
│       │   │   └── common.ts                # ApiErrorSchema, RecurrenceRuleSchema
│       │   └── types/
│       │       └── index.ts                 # z.infer<> exported types
│       ├── package.json
│       └── tsconfig.json
│
├── docker/
│   ├── radicale/
│   │   ├── config                           # Radicale config for local dev & integration tests
│   │   └── users                            # Pre-seeded test user credentials
│   └── Dockerfile                           # Multi-stage build (builder -> slim runtime)
├── docs/
│   └── ARCHITECTURE_PHASE_1.md
├── .env.example
├── .gitignore
├── docker-compose.dev.yml                   # Local dev: Calvora server + web + Radicale
├── docker-compose.yml                       # Production single-container deployment
├── package.json                             # Root scripts (dev, build, test, lint, typecheck)
├── pnpm-workspace.yaml
└── tsconfig.base.json                       # Shared strict TypeScript compiler options
```

---

## 2. SQLite Database Schema (Drizzle ORM)

SQLite is opened with `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`.

### Entity Relationship Overview

- `accounts` **1 ──<** `sessions`
- `accounts` **1 ──<** `calendars`
- `calendars` **1 ──<** `calendar_objects` *(verbatim `.ics` + ETag + sync state)*
- `calendar_objects` **1 ──<** `events` *(1 master row + 0..N `RECURRENCE-ID` override rows)*
- `calendar_objects` **1 ── 0..1** `todos` *(1 `VTODO` per `.ics` resource)*

### Drizzle Schema Definition (`apps/server/src/db/schema.ts`)

```typescript
import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

// 1. CalDAV Accounts (encrypted credentials at rest)
export const accounts = sqliteTable('accounts', {
  id: text('id').primaryKey(), // UUIDv4
  serverUrl: text('server_url').notNull(),
  principalUrl: text('principal_url').notNull(),
  calendarHomeUrl: text('calendar_home_url').notNull(),
  username: text('username').notNull(),
  encryptedPassword: text('encrypted_password').notNull(), // base64 AES-256-GCM ciphertext
  passwordIv: text('password_iv').notNull(), // base64 12-byte IV
  passwordTag: text('password_tag').notNull(), // base64 16-byte GCM auth tag
  defaultTimezone: text('default_timezone').notNull().default('UTC'),
  lastSyncAt: integer('last_sync_at'),
  lastSyncStatus: text('last_sync_status', { enum: ['idle', 'syncing', 'ok', 'error'] })
    .notNull()
    .default('idle'),
  lastSyncError: text('last_sync_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (t) => ({
  serverUserIdx: uniqueIndex('accounts_server_user_idx').on(t.serverUrl, t.username),
}));

// 2. Backend HttpOnly Sessions (token hashed with SHA-256)
export const sessions = sqliteTable('sessions', {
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
}, (t) => ({
  tokenHashIdx: uniqueIndex('sessions_token_hash_idx').on(t.tokenHash),
  accountIdx: index('sessions_account_idx').on(t.accountId),
}));

// 3. Discovered CalDAV Calendars
export const calendars = sqliteTable('calendars', {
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
}, (t) => ({
  accountHrefIdx: uniqueIndex('calendars_account_href_idx').on(t.accountId, t.href),
}));

// 4. Lossless Raw .ics Object Store (1 row = 1 CalDAV .ics resource)
export const calendarObjects = sqliteTable('calendar_objects', {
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
}, (t) => ({
  calHrefIdx: uniqueIndex('cal_objects_cal_href_idx').on(t.calendarId, t.href),
  calUidIdx: index('cal_objects_cal_uid_idx').on(t.calendarId, t.uid),
  syncStatusIdx: index('cal_objects_sync_status_idx').on(t.syncStatus),
}));

// 5. Indexed VEVENT Projection (Master events + RECURRENCE-ID overrides)
export const events = sqliteTable('events', {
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
}, (t) => ({
  calRangeIdx: index('events_cal_range_idx').on(t.calendarId, t.startAtUtc, t.endAtUtc),
  calRecurrenceIdx: index('events_cal_recurrence_idx').on(t.calendarId, t.hasRecurrence, t.recurrenceUntilUtc),
  objectIdx: index('events_object_idx').on(t.objectId),
  uidIdx: index('events_uid_idx').on(t.calendarId, t.uid),
}));

// 6. Indexed VTODO Projection (Tasks & Time-Blocking)
export const todos = sqliteTable('todos', {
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
}, (t) => ({
  objectUniqueIdx: uniqueIndex('todos_object_unique_idx').on(t.objectId),
  calStatusIdx: index('todos_cal_status_idx').on(t.calendarId, t.status, t.dueAtUtc),
}));
```

---

## 3. REST API Contract (`packages/shared` Zod DTOs)

All `/api/*` endpoints (except `POST /api/auth/connect` and `GET /api/health`) require a valid `HttpOnly` session cookie (`calvora_session`).

### Standard Error Envelope

```json
{
  "error": {
    "code": "ETAG_CONFLICT",
    "message": "The event was modified remotely on the CalDAV server.",
    "details": {}
  }
}
```

### Endpoints

| Method & Path | Purpose | Request Body / Query | Response (`2xx`) & Key Error Codes |
| --- | --- | --- | --- |
| `GET /api/health` | Liveness & DB check | — | `200 { ok: true, db: 'ok', version }` |
| `POST /api/auth/connect` | Verify CalDAV creds via `PROPFIND` discovery, encrypt password, create session cookie | `{ serverUrl, username, password, timezone? }` | `200 { session, account, calendars }` <br> `401` invalid CalDAV creds, `502` CalDAV unreachable |
| `POST /api/auth/logout` | Destroy server session & clear cookie | — | `204 No Content` |
| `GET /api/auth/session` | Current session & preferences | — | `200 { authenticated, userTimezone, defaultView, account }` <br> `401` unauthenticated |
| `PATCH /api/auth/preferences` | Update timezone / default view | `{ userTimezone?, defaultView? }` | `200 { userTimezone, defaultView }` |
| `GET /api/calendars` | List cached calendars | — | `200 { calendars: CalendarDto[], lastSyncAt }` |
| `PATCH /api/calendars/:id` | Toggle visibility or local display settings | `{ visible?, color? }` | `200 { calendar: CalendarDto }` |
| `POST /api/sync` | Trigger incremental (or full) CalDAV sync | `{ forceFull?: boolean, calendarId?: string }` | `200 { syncedCalendars, updatedObjects, deletedObjects, conflictsCount }` |
| `GET /api/events` | Query expanded occurrences in date window | Query: `start` (ISO), `end` (ISO), `tz` (IANA), `calendarIds?` (CSV) | `200 { occurrences: EventOccurrenceDto[], syncState }` |
| `POST /api/events` | Create `VEVENT`, persist to SQLite, `PUT` (`If-None-Match: *`) to CalDAV | `{ calendarId, summary, start, end, isAllDay, timezone, description?, location?, rrule?, linkedTodoUid? }` | `201 { event, occurrences }` <br> `400` validation error |
| `PATCH /api/events/:uid` | Update event or single recurring instance (`If-Match: <etag>`) | `{ calendarId, etag?, scope: 'all' \| 'this', recurrenceId?, summary?, start?, end?, isAllDay?, timezone?, description?, location?, rrule? }` | `200 { event, occurrences }` <br> `409 ETAG_CONFLICT` (`{ conflict }`) |
| `DELETE /api/events/:uid` | Delete event or exclude single occurrence (`EXDATE`) | Query/Body: `calendarId`, `etag?`, `scope: 'all' \| 'this'`, `recurrenceId?` | `200 { deleted: true }` <br> `409 ETAG_CONFLICT` |
| `GET /api/todos` | List `VTODO` items | Query: `calendarIds?`, `includeCompleted?` | `200 { todos: TodoDto[] }` |
| `POST /api/todos` | Create `VTODO` and sync to CalDAV | `{ calendarId, summary, description?, status?, priority?, due?, estimatedMinutes? }` | `201 { todo }` |
| `PATCH /api/todos/:uid` | Update `VTODO` (status toggle, details, due date) | `{ calendarId, etag?, summary?, description?, status?, priority?, percentComplete?, due?, estimatedMinutes? }` | `200 { todo }` <br> `409 ETAG_CONFLICT` |
| `DELETE /api/todos/:uid` | Delete `VTODO` from CalDAV & cache | Query: `calendarId`, `etag?` | `200 { deleted: true }` <br> `409 ETAG_CONFLICT` |
| `POST /api/todos/:uid/time-block` | Create a linked `VEVENT` from a `VTODO` (drag-and-drop time-blocking) | `{ sourceCalendarId, targetCalendarId, start, end, timezone }` | `201 { event, occurrence, todo }` |
| `GET /api/conflicts` | List objects in `conflict` sync state | — | `200 { conflicts: ConflictDto[] }` |
| `POST /api/conflicts/:objectId/resolve` | Resolve `412` conflict | `{ resolution: 'keep_local' \| 'keep_remote' }` | `200 { resolved: true, objectId }` |

---

## 4. Key Engineering Decisions

### 4.1 Incremental CalDAV Sync Strategy (Radicale & Baikal Compatible)
1. **Auto-Discovery:** Probe user URL with `PROPFIND Depth: 0` (`DAV:current-user-principal`), fallback to `/.well-known/caldav` if needed, then resolve `caldav:calendar-home-set`, then `PROPFIND Depth: 1` on home-set for calendars (`DAV:displayname`, `apple:calendar-color`, `caldav:supported-calendar-component-set`, `cs:getctag`, `DAV:sync-token`, `DAV:current-user-privilege-set`).
2. **Primary Incremental Path (`RFC 6578 sync-collection`):** If `calendars.syncToken` is present, issue `REPORT <DAV:sync-collection>` with `<DAV:sync-token>`. This returns only changed/new `href`s + `etag`s and deleted `<DAV:response>` (`404 Not Found`) items.
3. **Fallback / Initial Path (`ctag` + `etag` diff):** If the server does not support `sync-collection` (or returns `403`/`412` invalid sync-token), compare `cs:getctag` first; if unchanged, skip collection sync in 1 lightweight HTTP call. If `ctag` changed or is absent, run `PROPFIND Depth: 1` requesting *only* `DAV:getetag`, diff `(href, etag)` against local `calendar_objects`, delete locally vanished `href`s, and fetch changed/new `.ics` payloads in batches of 50 via `CALDAV:calendar-multiget`.

### 4.2 Lossless `.ics` Preservation & Round-Tripping
- **Never serialize from SQLite columns alone:** SQLite `events` and `todos` tables are *read-optimized projections*, not the canonical iCalendar serialization source.
- **Surgical mutation via `ical.js`:** On edit, `ics/mutator.ts` parses `calendar_objects.raw_ics` into an `ICAL.Component` tree (`VCALENDAR`), locates the target `VEVENT` / `VTODO` (by `UID` and optional `RECURRENCE-ID`), updates *only* the modified properties (`SUMMARY`, `DTSTART`, `DTEND`, `RRULE`, `EXDATE`, `STATUS`, etc.), updates `DTSTAMP` and increments `SEQUENCE`, and leaves all `VTIMEZONE`, `VALARM`, `ATTENDEE`, `ORGANIZER`, `CATEGORIES`, and `X-*` properties untouched.
- **Single-instance recurring edits (`scope: 'this'`):**
  - *Delete one occurrence:* Add an `EXDATE` matching the occurrence's original `DTSTART` to the master `VEVENT`.
  - *Modify one occurrence:* Clone or update a sibling `VEVENT` inside the *same* `.ics` resource with `RECURRENCE-ID` set to the original occurrence start time and the same `UID`.

### 4.3 Fast Range Queries & Timezone-Accurate `RRULE` Expansion
- `GET /api/events?start=...&end=...&tz=...` runs a single indexed SQLite query per visible calendar:
  ```sql
  WHERE calendar_id IN (...)
    AND (
      (has_recurrence = 0 AND start_at_utc < :rangeEnd AND end_at_utc > :rangeStart)
      OR
      (has_recurrence = 1 AND start_at_utc <= :rangeEnd AND (recurrence_until_utc IS NULL OR recurrence_until_utc >= :rangeStart))
    )
  ```
- Only matching objects are passed to `ics/recurrence.ts`, which expands `RRULE` instances within `[rangeStart, rangeEnd]`, filters out `EXDATE`s, overlays any `RECURRENCE-ID` exception components, and projects timestamps into the user's requested IANA timezone (`tz`).

### 4.4 Optimistic UI & `ETag` Conflict Safety (`If-Match`)
- **Frontend (TanStack Query):** Mutations (`onMutate`) immediately patch the query cache so dragging/resizing/creating feels instant, while storing a snapshot for automatic rollback on unrecoverable errors.
- **Backend (`If-Match`):**
  - Create: `PUT <calendarHref>/<uid>.ics` with `If-None-Match: *`.
  - Update / Delete: `PUT` or `DELETE` with `If-Match: "<storedEtag>"`.
  - On `412 Precondition Failed`: Backend fetches the current remote `.ics` + `ETag` via `GET`, saves them in `conflict_remote_ics` / `conflict_remote_etag`, sets `sync_status = 'conflict'`, and returns HTTP `409 ETAG_CONFLICT` so the user can inspect and resolve without losing data.

### 4.5 Security Model
- **Encryption at rest:** `APP_SECRET` (minimum 32-byte entropy) is passed through HKDF-SHA256 (`calvora-cred-enc-v1`) to derive a 256-bit AES-GCM key. Each stored CalDAV password uses a fresh 12-byte CSPRNG IV and stores `(encryptedPassword, passwordIv, passwordTag)`.
- **Session cookies:** `calvora_session` holds a 32-byte random base64url token (`HttpOnly; Path=/; SameSite=Lax; Secure` when HTTPS). SQLite stores only `SHA-256(token)`.
