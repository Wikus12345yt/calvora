import { and, asc, eq } from 'drizzle-orm';
import type { CalendarDto, UpdateCalendarRequest } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendars } from '../db/schema.js';
import { toCalendarDto } from './auth.service.js';
import { NotFoundError } from './errors.js';

export function listAccountCalendars(db: Db, accountId: string): CalendarDto[] {
  const rows = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    .orderBy(asc(calendars.displayName))
    .all();
  return rows.map(toCalendarDto);
}

export function updateCalendarSettings(
  db: Db,
  accountId: string,
  calendarId: string,
  patch: UpdateCalendarRequest,
): CalendarDto {
  const existing = db
    .select()
    .from(calendars)
    .where(and(eq(calendars.id, calendarId), eq(calendars.accountId, accountId)))
    .get();

  if (!existing) {
    throw new NotFoundError('Calendar not found');
  }

  const updates: Partial<typeof calendars.$inferInsert> = { updatedAt: Date.now() };
  if (patch.visible !== undefined) updates.visible = patch.visible;
  if (patch.color !== undefined) updates.color = patch.color;

  db.update(calendars).set(updates).where(eq(calendars.id, calendarId)).run();

  const updated = db.select().from(calendars).where(eq(calendars.id, calendarId)).get()!;
  return toCalendarDto(updated);
}
