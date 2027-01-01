import crypto from 'node:crypto';
import { and, eq, gt, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import type {
  CreateEventRequest,
  DeleteEventRequest,
  EventOccurrenceDto,
  ListEventsQuery,
  SyncStatus,
  UpdateEventRequest,
} from '@calvora/shared';
import type { Db } from '../db/client.js';
import {
  calendarObjects,
  calendars,
  events,
  type AccountRow,
  type CalendarRow,
} from '../db/schema.js';
import { CaldavPreconditionError } from '../caldav/errors.js';
import { createEventIcs, excludeOccurrenceIcs, mutateEventIcs } from '../ics/mutator.js';
import { parseCalendarObject } from '../ics/parser.js';
import { expandCalendarObjectEvents } from '../ics/recurrence.js';
import { parseIsoToUtcMs } from '../ics/timezones.js';
import {
  createClientForAccount,
  type CaldavClientFactory,
  type ICaldavClient,
} from './sync.service.js';
import { markObjectConflict, upsertCalendarObjectWithProjection } from './projection.js';
import { EtagConflictError, NotFoundError, ValidationError } from './errors.js';

export interface ServiceClientOptions {
  appSecret: string;
  clientFactory?: CaldavClientFactory;
  client?: ICaldavClient;
}

function getClient(account: AccountRow, options: ServiceClientOptions): ICaldavClient {
  return options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);
}

function buildObjectHref(calendarHref: string, uid: string): string {
  const base = calendarHref.endsWith('/') ? calendarHref : `${calendarHref}/`;
  return `${base}${encodeURIComponent(uid)}.ics`;
}

function assertCalendarOwnership(db: Db, accountId: string, calendarId: string): CalendarRow {
  const cal = db
    .select()
    .from(calendars)
    .where(and(eq(calendars.id, calendarId), eq(calendars.accountId, accountId)))
    .get();
  if (!cal) {
    throw new NotFoundError('Calendar not found');
  }
  return cal;
}

export function queryEventOccurrences(
  db: Db,
  accountId: string,
  query: ListEventsQuery,
  defaultTimezone: string,
): EventOccurrenceDto[] {
  const targetTz = query.tz ?? defaultTimezone;
  const rangeStartUtcMs = parseIsoToUtcMs(query.start, targetTz);
  const rangeEndUtcMs = parseIsoToUtcMs(query.end, targetTz);
  if (rangeEndUtcMs <= rangeStartUtcMs) {
    throw new ValidationError('Query end time must be after start time');
  }

  const accountCalendars = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    .all();

  const requestedIds = query.calendarIds
    ? query.calendarIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

  const activeCalendars = accountCalendars.filter((c) => {
    if (requestedIds) return requestedIds.includes(c.id);
    return c.visible;
  });

  if (activeCalendars.length === 0) return [];
  const activeIds = activeCalendars.map((c) => c.id);
  const calById = new Map(activeCalendars.map((c) => [c.id, c]));

  const candidateRows = db
    .select({ objectId: events.objectId })
    .from(events)
    .where(
      and(
        inArray(events.calendarId, activeIds),
        or(
          and(lt(events.startAtUtc, rangeEndUtcMs), gt(events.endAtUtc, rangeStartUtcMs)),
          and(
            eq(events.hasRecurrence, true),
            lte(events.startAtUtc, rangeEndUtcMs),
            or(isNull(events.recurrenceUntilUtc), gt(events.recurrenceUntilUtc, rangeStartUtcMs)),
          ),
        ),
      ),
    )
    .all();

  const uniqueObjectIds = [...new Set(candidateRows.map((r) => r.objectId))];
  if (uniqueObjectIds.length === 0) return [];

  const objects = db
    .select()
    .from(calendarObjects)
    .where(inArray(calendarObjects.id, uniqueObjectIds))
    .all();

  const occurrences: EventOccurrenceDto[] = [];
  for (const obj of objects) {
    const cal = calById.get(obj.calendarId);
    if (!cal) continue;
    const expanded = expandCalendarObjectEvents({
      objectId: obj.id,
      calendarId: obj.calendarId,
      etag: obj.etag,
      syncStatus: obj.syncStatus as SyncStatus,
      rawIcs: obj.rawIcs,
      rangeStartUtcMs,
      rangeEndUtcMs,
      targetTimezone: targetTz,
      calendarTimezone: cal.timezone ?? 'UTC',
    });
    occurrences.push(...expanded);
  }

  occurrences.sort((a, b) => a.startUtcMs - b.startUtcMs);
  return occurrences;
}

export async function createEvent(
  db: Db,
  account: AccountRow,
  input: CreateEventRequest,
  targetTimezone: string,
  options: ServiceClientOptions,
): Promise<{ objectId: string; uid: string; etag: string | null; occurrences: EventOccurrenceDto[] }> {
  const calendar = assertCalendarOwnership(db, account.id, input.calendarId);
  if (calendar.readOnly) {
    throw new ValidationError('Calendar is read-only');
  }

  const uid = crypto.randomUUID();
  const eventTz = input.timezone ?? targetTimezone;
  const rawIcs = createEventIcs({
    uid,
    summary: input.summary,
    start: input.start,
    end: input.end,
    isAllDay: input.isAllDay,
    timezone: eventTz,
    description: input.description ?? null,
    location: input.location ?? null,
    status: input.status,
    rrule: input.rrule ?? null,
    linkedTodoUid: input.linkedTodoUid ?? null,
    reminderMinutes: input.reminderMinutes,
  });

  const href = buildObjectHref(calendar.href, uid);
  const client = getClient(account, options);
  const putResult = await client.putObject(href, rawIcs, { ifNoneMatch: true });

  let finalEtag = putResult.etag;
  if (!finalEtag) {
    try {
      const fetched = await client.getObject(href);
      finalEtag = fetched.etag;
    } catch {
      finalEtag = null;
    }
  }

  const stored = upsertCalendarObjectWithProjection(db, {
    calendarId: calendar.id,
    href,
    etag: finalEtag,
    rawIcs,
    calendarTimezone: calendar.timezone ?? 'UTC',
    syncStatus: 'synced',
  });

  const startMs = parseIsoToUtcMs(input.start, eventTz);
  const endMs = parseIsoToUtcMs(input.end, eventTz);
  const occurrences = expandCalendarObjectEvents({
    objectId: stored.objectId,
    calendarId: calendar.id,
    etag: stored.etag,
    syncStatus: 'synced',
    rawIcs,
    rangeStartUtcMs: startMs - 86_400_000,
    rangeEndUtcMs: endMs + 86_400_000,
    targetTimezone,
    calendarTimezone: calendar.timezone ?? 'UTC',
  });

  return {
    objectId: stored.objectId,
    uid: stored.uid,
    etag: stored.etag,
    occurrences,
  };
}

export async function updateEvent(
  db: Db,
  account: AccountRow,
  uid: string,
  input: UpdateEventRequest,
  targetTimezone: string,
  options: ServiceClientOptions,
): Promise<{ objectId: string; uid: string; etag: string | null; occurrences: EventOccurrenceDto[] }> {
  const calendar = assertCalendarOwnership(db, account.id, input.calendarId);
  if (calendar.readOnly) {
    throw new ValidationError('Calendar is read-only');
  }

  const obj = db
    .select()
    .from(calendarObjects)
    .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.uid, uid)))
    .get();

  if (!obj) {
    throw new NotFoundError('Event not found');
  }

  if (input.scope === 'this' && !input.recurrenceId) {
    throw new ValidationError('recurrenceId is required when scope is "this"');
  }

  const updatedIcs = mutateEventIcs(obj.rawIcs, {
    scope: input.scope,
    recurrenceId: input.recurrenceId,
    summary: input.summary,
    start: input.start,
    end: input.end,
    isAllDay: input.isAllDay,
    timezone: input.timezone,
    description: input.description,
    location: input.location,
    status: input.status,
    rrule: input.rrule,
    reminderMinutes: input.reminderMinutes,
  });

  const expectedEtag = input.etag ?? obj.etag;
  const client = getClient(account, options);

  let putResult;
  try {
    putResult = await client.putObject(obj.href, updatedIcs, {
      ifMatch: expectedEtag,
    });
  } catch (err) {
    if (err instanceof CaldavPreconditionError) {
      let remoteEtag: string | null = null;
      let remoteIcs: string | null = null;
      let remoteSummary: string | null = null;
      try {
        const remote = await client.getObject(obj.href);
        remoteEtag = remote.etag;
        remoteIcs = remote.rawIcs;
        const parsedRemote = parseCalendarObject(remote.rawIcs, calendar.timezone ?? 'UTC');
        remoteSummary = parsedRemote.events[0]?.summary ?? null;
      } catch {
        // Remote object may have been deleted or unreachable
      }

      upsertCalendarObjectWithProjection(db, {
        existingObjectId: obj.id,
        calendarId: calendar.id,
        href: obj.href,
        etag: expectedEtag,
        rawIcs: updatedIcs,
        calendarTimezone: calendar.timezone ?? 'UTC',
        syncStatus: 'conflict',
        conflictRemoteEtag: remoteEtag,
        conflictRemoteIcs: remoteIcs,
      });

      throw new EtagConflictError({
        objectId: obj.id,
        uid,
        expectedEtag,
        remoteEtag,
        remoteSummary,
      });
    }
    throw err;
  }

  let finalEtag = putResult.etag;
  if (!finalEtag) {
    try {
      const fetched = await client.getObject(obj.href);
      finalEtag = fetched.etag;
    } catch {
      finalEtag = expectedEtag;
    }
  }

  const stored = upsertCalendarObjectWithProjection(db, {
    existingObjectId: obj.id,
    calendarId: calendar.id,
    href: obj.href,
    etag: finalEtag,
    rawIcs: updatedIcs,
    calendarTimezone: calendar.timezone ?? 'UTC',
    syncStatus: 'synced',
  });

  const parsed = parseCalendarObject(updatedIcs, calendar.timezone ?? 'UTC');
  const anchorStart = parsed.events[0]?.startAtUtc ?? Date.now();
  const anchorEnd = parsed.events[0]?.endAtUtc ?? anchorStart + 3_600_000;

  const occurrences = expandCalendarObjectEvents({
    objectId: stored.objectId,
    calendarId: calendar.id,
    etag: stored.etag,
    syncStatus: 'synced',
    rawIcs: updatedIcs,
    rangeStartUtcMs: anchorStart - 86_400_000,
    rangeEndUtcMs: anchorEnd + 86_400_000,
    targetTimezone,
    calendarTimezone: calendar.timezone ?? 'UTC',
  });

  return {
    objectId: stored.objectId,
    uid: stored.uid,
    etag: stored.etag,
    occurrences,
  };
}

export async function deleteEvent(
  db: Db,
  account: AccountRow,
  uid: string,
  query: DeleteEventRequest,
  options: ServiceClientOptions,
): Promise<{ deleted: true; uid: string; scope: 'all' | 'this' }> {
  const calendar = assertCalendarOwnership(db, account.id, query.calendarId);
  if (calendar.readOnly) {
    throw new ValidationError('Calendar is read-only');
  }

  const obj = db
    .select()
    .from(calendarObjects)
    .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.uid, uid)))
    .get();

  if (!obj) {
    throw new NotFoundError('Event not found');
  }

  const expectedEtag = query.etag ?? obj.etag;
  const client = getClient(account, options);

  if (query.scope === 'this') {
    if (!query.recurrenceId) {
      throw new ValidationError('recurrenceId is required when deleting a single occurrence');
    }
    const updatedIcs = excludeOccurrenceIcs(obj.rawIcs, query.recurrenceId); {
      try {
        const putResult = await client.putObject(obj.href, updatedIcs, { ifMatch: expectedEtag });
        upsertCalendarObjectWithProjection(db, {
          existingObjectId: obj.id,
          calendarId: calendar.id,
          href: obj.href,
          etag: putResult.etag ?? expectedEtag,
          rawIcs: updatedIcs,
          calendarTimezone: calendar.timezone ?? 'UTC',
          syncStatus: 'synced',
        });
      } catch (err) {
        if (err instanceof CaldavPreconditionError) {
          let remoteEtag: string | null = null;
          let remoteIcs: string | null = null;
          try {
            const remote = await client.getObject(obj.href);
            remoteEtag = remote.etag;
            remoteIcs = remote.rawIcs;
          } catch {
            // ignore
          }
          markObjectConflict(db, obj.id, remoteEtag, remoteIcs);
          throw new EtagConflictError({
            objectId: obj.id,
            uid,
            expectedEtag,
            remoteEtag,
          });
        }
        throw err;
      }
    }
    return { deleted: true, uid, scope: 'this' };
  }

  try {
    await client.deleteObject(obj.href, { ifMatch: expectedEtag });
  } catch (err) {
    if (err instanceof CaldavPreconditionError) {
      let remoteEtag: string | null = null;
      let remoteIcs: string | null = null;
      try {
        const remote = await client.getObject(obj.href);
        remoteEtag = remote.etag;
        remoteIcs = remote.rawIcs;
      } catch {
        // ignore
      }
      markObjectConflict(db, obj.id, remoteEtag, remoteIcs);
      throw new EtagConflictError({
        objectId: obj.id,
        uid,
        expectedEtag,
        remoteEtag,
      });
    }
    throw err;
  }

  db.delete(calendarObjects).where(eq(calendarObjects.id, obj.id)).run();
  return { deleted: true, uid, scope: 'all' };
}
