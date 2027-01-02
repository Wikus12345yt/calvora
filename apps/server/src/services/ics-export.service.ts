import ICAL from 'ical.js';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { calendarObjects, calendars, type AccountRow } from '../db/schema.js';
import { AppError, NotFoundError } from './errors.js';

// Bound synchronous parsing and response construction on the API process.
const MAX_EXPORT_BYTES = 16 * 1024 * 1024;
const MAX_EXPORT_OBJECTS = 10_000;

interface ExportResource {
  rawIcs: string;
  uid: string;
  componentType: 'VEVENT' | 'VTODO';
}

function invalidResource(): never {
  throw new AppError(409, 'INVALID_CALENDAR_RESOURCE',
    'A saved calendar resource cannot be exported safely. Synchronize and try again.');
}

function readResource(row: ExportResource): ICAL.Component[] {
  const source = ICAL.Component.fromString(row.rawIcs);
  if (source.name !== 'vcalendar' || !row.uid) invalidResource();
  const components = source.getAllSubcomponents();
  let primaryCount = 0;
  for (const component of components) {
    if (component.name === 'vtimezone') continue;
    // A CalDAV resource contains one UID, possibly with recurrence overrides.
    if (component.name !== row.componentType.toLowerCase() ||
        component.getFirstPropertyValue('uid') !== row.uid) invalidResource();
    primaryCount++;
  }
  if (!primaryCount) invalidResource();
  return components;
}

function assembleCalendar(rows: ExportResource[]): string {
  const zones = new Map<string, string>();
  const entries: string[] = [];
  for (const row of rows) {
    for (const component of readResource(row)) {
      // Serialize complete components, never rebuild from the lossy SQLite projections.
      // This retains EXDATE, RECURRENCE-ID, nested VALARM and vendor properties.
      const serialized = component.toString();
      if (component.name !== 'vtimezone') {
        entries.push(serialized);
        continue;
      }
      const tzid = component.getFirstPropertyValue('tzid');
      if (typeof tzid !== 'string' || !tzid) invalidResource();
      const previous = zones.get(tzid);
      if (previous !== undefined && previous !== serialized) {
        throw new AppError(409, 'EXPORT_TIMEZONE_CONFLICT',
          'This calendar contains incompatible definitions of the same timezone. Export individual events instead.');
      }
      zones.set(tzid, serialized);
    }
  }
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Calvora//CalDAV Client//EN',
    'CALSCALE:GREGORIAN',
    ...zones.values(),
    ...entries,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export function exportCalendarIcs(
  db: Db,
  account: AccountRow,
  calendarId: string,
  eventObjectId?: string,
): string {
  const single = eventObjectId !== undefined;
  const rows = db.transaction(tx => {
    const calendar = tx.select({ id: calendars.id }).from(calendars)
      .where(and(eq(calendars.id, calendarId), eq(calendars.accountId, account.id))).get();
    if (!calendar) throw new NotFoundError('Calendar not found');

    const scope = and(
      eq(calendarObjects.calendarId, calendar.id),
      single ? eq(calendarObjects.id, eventObjectId) : undefined,
      single ? eq(calendarObjects.componentType, 'VEVENT') : undefined,
    );
    // Check bounds before materializing any raw calendar text in JavaScript.
    const stats = tx.select({
      count: sql<number>`count(*)`,
      bytes: sql<number>`coalesce(sum(length(cast(${calendarObjects.rawIcs} as blob))), 0)`,
      unsettled: sql<number>`count(*) filter (where ${calendarObjects.syncStatus} <> 'synced')`,
    }).from(calendarObjects).where(scope).get()!;

    if (!stats.count) {
      if (single) throw new NotFoundError('Event not found');
      throw new AppError(409, 'EMPTY_CALENDAR', 'This calendar has no saved events or tasks to export.');
    }
    if (stats.unsettled) {
      throw new AppError(409, 'EXPORT_NOT_SYNCED',
        'Finish pending changes and resolve synchronization conflicts before exporting.');
    }
    if (!single && (account.lastSyncStatus === 'syncing' || account.lastSyncStatus === 'error')) {
      throw new AppError(409, 'EXPORT_SYNC_INCOMPLETE',
        'Complete a successful synchronization before exporting the full calendar.');
    }
    if (stats.bytes > MAX_EXPORT_BYTES || stats.count > MAX_EXPORT_OBJECTS) {
      throw new AppError(409, 'EXPORT_TOO_LARGE',
        'Export exceeds the limit of 16 MiB or 10,000 saved resources. Export individual events instead.');
    }
    return tx.select({
      rawIcs: calendarObjects.rawIcs,
      uid: calendarObjects.uid,
      componentType: calendarObjects.componentType,
    }).from(calendarObjects).where(scope).orderBy(asc(calendarObjects.href)).all();
  });

  // Parse outside the read transaction. No DAV request or cache mutation is needed.
  try {
    if (single) {
      const row = rows[0]!;
      readResource(row);
      return row.rawIcs;
    }
    return assembleCalendar(rows);
  } catch (error) {
    if (error instanceof AppError) throw error;
    // Do not leak calendar contents in parser errors or API logs.
    return invalidResource();
  }
}
