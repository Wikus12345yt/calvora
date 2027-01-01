import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { CalendarDto, CreateCalendarRequest, UpdateCalendarRequest } from '@calvora/shared';
import { CaldavError } from '../caldav/errors.js';
import type { Db } from '../db/client.js';
import { calendars, type AccountRow } from '../db/schema.js';
import { toCalendarDto } from './auth.service.js';
import { AppError, NotFoundError } from './errors.js';
import { createClientForAccount, queueCalendarWrite, type SyncAccountOptions } from './sync.service.js';

type WriteOptions = Pick<SyncAccountOptions, 'appSecret' | 'clientFactory'>;

function handleWriteError(error: unknown): never {
  if (error instanceof CaldavError && error.statusCode === 403) {
    throw new AppError(403, 'CALENDAR_WRITE_DENIED', 'The CalDAV server denied this calendar change.');
  }
  throw error;
}

export function listAccountCalendars(db: Db, accountId: string): CalendarDto[] {
  const rows = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    .orderBy(asc(calendars.displayName), asc(calendars.href))
    .all();
  return rows.map(toCalendarDto);
}

export function createCalendar(
  db: Db,
  account: AccountRow,
  input: CreateCalendarRequest,
  options: WriteOptions,
): Promise<CalendarDto> {
  return queueCalendarWrite(db, account.id, async () => {
    const client = createClientForAccount(account, options.appSecret, options.clientFactory);
    const home = account.calendarHomeUrl.replace(/\/?$/, '/');
    const href = `${home}${randomUUID()}/`;
    await client.createCalendar(href, input.displayName).catch(handleWriteError);

    // A 201 confirms both requested component types. Cache only this collection;
    // the next discovery will fill in server metadata and the initial sync token.
    const now = Date.now();
    const created = db.insert(calendars).values({
      id: randomUUID(), accountId: account.id, href, displayName: input.displayName,
      supportsVevent: true, supportsVtodo: true, timezone: 'UTC', createdAt: now, updatedAt: now,
    }).returning().get();
    return toCalendarDto(created);
  });
}

export function updateCalendarSettings(
  db: Db,
  account: AccountRow,
  calendarId: string,
  patch: UpdateCalendarRequest,
  options: WriteOptions,
): Promise<CalendarDto> {
  const owned = and(eq(calendars.id, calendarId), eq(calendars.accountId, account.id));
  const save = async () => {
    const { displayName, visible, color } = patch;
    if (displayName !== undefined) {
      const existing = db.select().from(calendars).where(owned).get();
      if (!existing) throw new NotFoundError('Calendar not found');
      if (existing.readOnly) {
        throw new AppError(403, 'CALENDAR_READ_ONLY', 'This calendar is read-only.');
      }
      const client = createClientForAccount(account, options.appSecret, options.clientFactory);
      await client.renameCalendar(existing.href, displayName).catch(handleWriteError);
    }

    // Drizzle skips undefined columns. Apply local preferences only after a
    // requested rename succeeds, without resetting tokens, colors or visibility.
    const updated = db.update(calendars).set({ displayName, visible, color, updatedAt: Date.now() })
      .where(owned).returning().get();
    if (!updated) throw new NotFoundError('Calendar not found');
    return toCalendarDto(updated);
  };
  return patch.displayName === undefined ? save() : queueCalendarWrite(db, account.id, save);
}
