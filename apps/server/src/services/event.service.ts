import crypto from 'node:crypto';
import { and, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type {
  CreateEventRequest,
  DeleteEventRequest,
  EventOccurrenceDto,
  ListEventsQuery,
  MoveEventRequest,
  RecurrenceEditScope,
  RecurrencePreview,
  RecurrencePreviewQuery,
  SyncStatus,
  UpdateEventRequest,
} from '@calvora/shared';
import { RECURRENCE_PREVIEW_COUNT } from '@calvora/shared';
import type { Db } from '../db/client.js';
import {
  calendarObjects,
  calendars,
  events,
  type AccountRow,
  type CalendarObjectRow,
  type CalendarRow,
} from '../db/schema.js';
import {
  CaldavAuthError, CaldavNetworkError, CaldavNotFoundError, CaldavPreconditionError,
} from '../caldav/errors.js';
import { normalizeEtag } from '../caldav/xml-parser.js';
import { isMeeting, sameContent } from '../ics/compare.js';
import { createEventIcs, excludeOccurrenceIcs, mutateEventIcs, type MutateEventIcsPatch } from '../ics/mutator.js';
import { parseCalendarObject } from '../ics/parser.js';
import { expandCalendarObjectEvents } from '../ics/recurrence.js';
import { SeriesCut, seriesContent, splitError } from '../ics/split.js';
import { parseIsoToUtcMs } from '../ics/timezones.js';
import { checkRemoteDuplicates } from './ics-import.service.js';
import {
  createClientForAccount,
  queueCalendarWrite,
  type CaldavClientFactory,
  type ICaldavClient,
} from './sync.service.js';
import { markObjectConflict, upsertCalendarObjectWithProjection } from './projection.js';
import { offerUndo } from './undo.service.js';
import { AppError, EtagConflictError, NotFoundError, ValidationError } from './errors.js';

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
            // UNTIL limits starts: the last occurrence can still run into, or as an all-day date touch, the range.
            or(isNull(events.recurrenceUntilUtc), gt(
              sql`${events.recurrenceUntilUtc} + ${events.endAtUtc} - ${events.startAtUtc} + 86400000`,
              rangeStartUtcMs,
            )),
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

  if (input.scope !== 'all' && !input.recurrenceId) {
    throw new ValidationError(`recurrenceId is required when scope is "${input.scope}"`);
  }

  const patch = {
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
  };
  let updatedIcs: string;
  if (input.scope === 'following') {
    const cut = new SeriesCut(obj.rawIcs, input.recurrenceId!, calendar.timezone ?? 'UTC');
    if (!cut.isWhole) return splitSeries(db, account, uid, input, patch, targetTimezone, options);
    updatedIcs = cut.isFirst ? mutateEventIcs(obj.rawIcs, { ...patch, scope: 'all' }) : cut.continue(uid, patch);
  } else {
    updatedIcs = mutateEventIcs(obj.rawIcs, { ...patch, scope: input.scope, recurrenceId: input.recurrenceId });
  }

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

  return describeEvent(stored, calendar, targetTimezone);
}

/** A saved event with the occurrences around its start. */
function describeEvent(
  stored: { objectId: string; uid: string; etag: string | null; rawIcs: string },
  calendar: CalendarRow,
  targetTimezone: string,
): { objectId: string; uid: string; etag: string | null; occurrences: EventOccurrenceDto[] } {
  const parsed = parseCalendarObject(stored.rawIcs, calendar.timezone ?? 'UTC');
  const anchorStart = parsed.events[0]?.startAtUtc ?? Date.now();
  const anchorEnd = parsed.events[0]?.endAtUtc ?? anchorStart + 3_600_000;

  const occurrences = expandCalendarObjectEvents({
    objectId: stored.objectId,
    calendarId: calendar.id,
    etag: stored.etag,
    syncStatus: 'synced',
    rawIcs: stored.rawIcs,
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
): Promise<{ deleted: true; uid: string; scope: RecurrenceEditScope; undoToken?: string }> {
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

  if (query.scope === 'following') {
    if (!query.recurrenceId) {
      throw new ValidationError('recurrenceId is required when deleting this and following occurrences');
    }
    const cut = new SeriesCut(obj.rawIcs, query.recurrenceId, calendar.timezone ?? 'UTC');
    if (!cut.isWhole) return endSeries(db, account, uid, query, options);
  }

  const expectedEtag = query.etag ?? obj.etag;
  const client = getClient(account, options);

  if (query.scope === 'this') {
    if (!query.recurrenceId) {
      throw new ValidationError('recurrenceId is required when deleting a single occurrence');
    }
    const updatedIcs = excludeOccurrenceIcs(obj.rawIcs, query.recurrenceId);
    let undo: { undoToken?: string };
    {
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
        undo = offerUndo(db, account.id, obj, expectedEtag, putResult);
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
    return { deleted: true, uid, scope: 'this', ...undo };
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
  return { deleted: true, uid, scope: 'all', ...offerUndo(db, account.id, obj, expectedEtag, null) };
}

interface SplittableSeries {
  calendar: CalendarRow;
  obj: CalendarObjectRow;
}

/** Call inside the write queue, where the cached copy can no longer be replaced by a sync. */
function assertSplittableSeries(
  db: Db, accountId: string, uid: string, input: { calendarId: string; etag?: string | null },
): SplittableSeries {
  const calendar = assertCalendarOwnership(db, accountId, input.calendarId);
  if (calendar.readOnly) throw new ValidationError('Calendar is read-only');
  const obj = db
    .select()
    .from(calendarObjects)
    .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.uid, uid),
      eq(calendarObjects.componentType, 'VEVENT')))
    .get();
  if (!obj) throw new NotFoundError('Event not found');
  if (obj.syncStatus !== 'synced') throw splitError('SPLIT_NOT_SYNCED');
  if (input.etag && normalizeEtag(input.etag) !== normalizeEtag(obj.etag)) throw splitError('SPLIT_CHANGED');
  if (isMeeting(obj.rawIcs)) throw splitError('SPLIT_MEETING');
  return { calendar, obj };
}

/** Delete the selected occurrence and all later ones. */
function endSeries(
  db: Db,
  account: AccountRow,
  uid: string,
  query: DeleteEventRequest,
  options: ServiceClientOptions,
): Promise<{ deleted: true; uid: string; scope: 'following'; undoToken?: string }> {
  return queueCalendarWrite(db, account.id, async () => {
    const { calendar, obj } = assertSplittableSeries(db, account.id, uid, query);
    const head = new SeriesCut(obj.rawIcs, query.recurrenceId!, calendar.timezone ?? 'UTC').end();
    // Without a version the series could not be replaced conditionally.
    if (!obj.etag) throw splitError('SPLIT_CHANGED');
    const client = getClient(account, options);
    let saved;
    try {
      saved = await client.putObject(obj.href, head, { ifMatch: obj.etag });
    } catch (err) {
      if (!(err instanceof CaldavPreconditionError)) throw err;
      const remote = await client.getObject(obj.href).catch(() => null);
      markObjectConflict(db, obj.id, remote?.etag ?? null, remote?.rawIcs ?? null);
      throw new EtagConflictError({ objectId: obj.id, uid, expectedEtag: obj.etag, remoteEtag: remote?.etag ?? null });
    }
    upsertCalendarObjectWithProjection(db, {
      existingObjectId: obj.id,
      calendarId: calendar.id,
      href: obj.href,
      etag: saved.etag ?? await client.getObject(obj.href).then((remote) => remote.etag, () => null),
      rawIcs: head,
      calendarTimezone: calendar.timezone ?? 'UTC',
      syncStatus: 'synced',
    });
    return { deleted: true, uid, scope: 'following', ...offerUndo(db, account.id, obj, obj.etag, saved) };
  });
}

/**
 * Change the selected occurrence and all later ones. They are first stored as a new series; only then
 * is the original shortened, so at every moment each occurrence exists at least once.
 */
function splitSeries(
  db: Db,
  account: AccountRow,
  uid: string,
  input: UpdateEventRequest,
  patch: MutateEventIcsPatch,
  targetTimezone: string,
  options: ServiceClientOptions,
): Promise<{ objectId: string; uid: string; etag: string | null; occurrences: EventOccurrenceDto[] }> {
  return queueCalendarWrite(db, account.id, async () => {
    const { calendar, obj } = assertSplittableSeries(db, account.id, uid, input);
    const calendarTimezone = calendar.timezone ?? 'UTC';
    const client = getClient(account, options);
    let original;
    try {
      original = await client.getObject(obj.href);
    } catch (err) {
      if (err instanceof CaldavNotFoundError) throw splitError('SPLIT_CHANGED');
      throw err;
    }
    const etag = normalizeEtag(original.etag);
    if (!etag || etag !== normalizeEtag(obj.etag)) throw splitError('SPLIT_CHANGED');
    if (isMeeting(original.rawIcs)) throw splitError('SPLIT_MEETING');

    const tailUid = crypto.randomUUID();
    const cut = new SeriesCut(original.rawIcs, input.recurrenceId!, calendarTimezone);
    const head = cut.end();
    const tail = cut.continue(tailUid, patch);
    const href = buildObjectHref(calendar.href, tailUid);

    const store = (ics: string, savedEtag: string | null, target: { href: string; existingObjectId?: string }) =>
      upsertCalendarObjectWithProjection(db, {
        ...target, calendarId: calendar.id, etag: savedEtag, rawIcs: ics, calendarTimezone, syncStatus: 'synced',
      });
    const readOriginal = async () => {
      try {
        return await client.getObject(obj.href);
      } catch {
        return null;
      }
    };
    const isUntouched = (saved: { etag: string | null; rawIcs: string } | null) => saved !== null &&
      normalizeEtag(saved.etag) === etag && sameContent(saved.rawIcs, original.rawIcs);
    /** Withdraw the new series only while the original is known to still hold every occurrence. */
    const withdrawTail = async (tailEtag: string | null): Promise<boolean> => {
      if (!tailEtag || !isUntouched(await readOriginal())) return false;
      try {
        await client.deleteObject(href, { ifMatch: tailEtag });
        return true;
      } catch {
        return false;
      }
    };

    /** Whatever was stored must be visible, so that the user can decide. */
    const showTail = async () => {
      try {
        const saved = await client.getObject(href);
        store(saved.rawIcs, saved.etag, { href });
      } catch {
        // The next sync will find it.
      }
    };

    let created;
    try {
      created = await client.putObject(href, tail, { ifNoneMatch: true });
    } catch (err) {
      // An interrupted write may still have been stored, or be stored later.
      const state = await resourceState(client, href);
      if (state === 'present') await showTail();
      throw splitError(err instanceof CaldavAuthError || (!(err instanceof CaldavNetworkError) && state === 'missing')
        ? 'SPLIT_REFUSED' : 'SPLIT_UNCONFIRMED');
    }

    let copy;
    try {
      const saved = await client.getObject(href);
      if (seriesContent(saved.rawIcs, calendarTimezone) === seriesContent(tail, calendarTimezone)) copy = saved;
    } catch {
      // Handled below: an unreadable series is not a confirmed one.
    }
    if (!copy) {
      if (await withdrawTail(created.etag)) throw splitError('SPLIT_REFUSED');
      await showTail();
      throw splitError('SPLIT_UNCONFIRMED');
    }

    let headEtag: string | null;
    try {
      headEtag = (await client.putObject(obj.href, head, { ifMatch: etag })).etag ?? (await readOriginal())?.etag ?? null;
    } catch (err) {
      const saved = await readOriginal();
      if (!saved || !sameContent(saved.rawIcs, head)) {
        // After a timeout the server may still finish the write, so only a clear refusal is undone.
        if ((err instanceof CaldavPreconditionError || err instanceof CaldavAuthError) && await withdrawTail(copy.etag)) {
          throw splitError('SPLIT_REFUSED');
        }
        store(copy.rawIcs, copy.etag, { href });
        if (saved) store(saved.rawIcs, saved.etag, { href: obj.href, existingObjectId: obj.id });
        throw splitError('SPLIT_PARTIAL');
      }
      headEtag = saved.etag;
    }

    store(head, headEtag, { href: obj.href, existingObjectId: obj.id });
    return describeEvent(store(copy.rawIcs, copy.etag, { href }), calendar, targetTimezone);
  });
}

/** First dates of a rule, computed from the same resource and by the same code as a saved event. */
export function previewRecurrence(
  db: Db,
  accountId: string,
  query: RecurrencePreviewQuery,
  targetTimezone: string,
): RecurrencePreview {
  const timezone = query.timezone ?? targetTimezone;
  let calendarTimezone = 'UTC';
  let rawIcs: string;
  if (query.calendarId && query.uid) {
    const calendar = assertCalendarOwnership(db, accountId, query.calendarId);
    calendarTimezone = calendar.timezone ?? 'UTC';
    const obj = db
      .select()
      .from(calendarObjects)
      .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.uid, query.uid),
        eq(calendarObjects.componentType, 'VEVENT')))
      .get();
    if (!obj) throw new NotFoundError('Event not found');
    const patch = {
      rrule: query.rrule,
      ...(query.start && {
        start: query.start,
        end: query.end,
        isAllDay: query.isAllDay === undefined ? undefined : query.isAllDay === 'true',
        timezone,
      }),
    };
    const cut = query.recurrenceId ? new SeriesCut(obj.rawIcs, query.recurrenceId, calendarTimezone) : null;
    rawIcs = cut && !cut.isFirst ? cut.continue('preview', patch) : mutateEventIcs(obj.rawIcs, patch);
  } else {
    if (!query.start || !query.end) throw new ValidationError('start and end are required');
    if (parseIsoToUtcMs(query.end, timezone) < parseIsoToUtcMs(query.start, timezone)) {
      throw new ValidationError('Event end time must be on or after start time');
    }
    rawIcs = createEventIcs({
      uid: 'preview', summary: '', start: query.start, end: query.end,
      isAllDay: query.isAllDay === 'true', timezone, rrule: query.rrule,
    });
  }

  const found = expandCalendarObjectEvents({
    objectId: 'preview', calendarId: 'preview', etag: null, syncStatus: 'synced', rawIcs,
    rangeStartUtcMs: -Infinity, rangeEndUtcMs: Infinity, targetTimezone, calendarTimezone,
    limit: RECURRENCE_PREVIEW_COUNT + 1,
  });
  return {
    isAllDay: found[0]?.isAllDay ?? false,
    startsUtcMs: found.slice(0, RECURRENCE_PREVIEW_COUNT).map(occurrence => occurrence.startUtcMs),
    hasMore: found.length > RECURRENCE_PREVIEW_COUNT,
  };
}

const MOVE_ERRORS = {
  MOVE_NOT_SYNCED: [409, 'This event has unsynchronized changes or a conflict. Resolve it before moving.'],
  MOVE_MEETING: [400, 'A meeting with participants cannot be moved, because the server could send cancellations or new invitations.'],
  MOVE_TARGET_EXISTS: [409, 'The target calendar already contains this event. Nothing was moved.'],
  MOVE_TARGET_UNVERIFIED: [502, 'Could not check the target calendar for this event. Nothing was moved.'],
  MOVE_TARGET_REFUSED: [502, 'The target calendar did not accept the event. Nothing was moved.'],
  MOVE_UNCONFIRMED: [502, 'The copy could not be confirmed. The original was kept, but a copy may also exist in the target calendar.'],
  MOVE_SOURCE_CHANGED: [409, 'The event changed on the server. Nothing was moved. Synchronize and try again.'],
  MOVE_SOURCE_REFUSED: [502, 'The source calendar did not allow removing the event. Nothing was moved.'],
  MOVE_PARTIAL: [502, 'The original could not be removed, so the event may now be in both calendars.'],
} as const;

function moveError(code: keyof typeof MOVE_ERRORS): AppError {
  const [status, message] = MOVE_ERRORS[code];
  return new AppError(status, code, message);
}

/** A predictable name lets If-None-Match stop a concurrent copy; unusual UIDs must not shape the URL. */
function moveHref(calendarHref: string, uid: string): string {
  return buildObjectHref(calendarHref, /^\w[\w.-]{0,199}$/.test(uid) ? uid
    : crypto.createHash('sha256').update(uid).digest('hex'));
}

async function resourceState(client: ICaldavClient, href: string): Promise<'present' | 'missing' | 'unknown'> {
  try {
    await client.getObject(href);
    return 'present';
  } catch (err) {
    return err instanceof CaldavNotFoundError ? 'missing' : 'unknown';
  }
}

/**
 * Move a whole resource. The source is deleted only after the copy was read back from the target,
 * and the copy is withdrawn only while the source is known to exist.
 */
export function moveEvent(
  db: Db,
  account: AccountRow,
  uid: string,
  input: MoveEventRequest,
  options: ServiceClientOptions,
): Promise<{ objectId: string; uid: string; etag: string | null; calendarId: string }> {
  // Queued so that a sync cannot observe, or cache, only one half of the move.
  return queueCalendarWrite(db, account.id, async () => {
    const source = assertCalendarOwnership(db, account.id, input.calendarId);
    const target = assertCalendarOwnership(db, account.id, input.targetCalendarId);
    if (source.id === target.id) throw new ValidationError('Select a different calendar');
    if (source.readOnly || target.readOnly) throw new ValidationError('Calendar is read-only');
    if (!target.supportsVevent) throw new ValidationError('The target calendar does not support events');

    const obj = db
      .select()
      .from(calendarObjects)
      .where(and(eq(calendarObjects.calendarId, source.id), eq(calendarObjects.uid, uid),
        eq(calendarObjects.componentType, 'VEVENT')))
      .get();
    if (!obj) throw new NotFoundError('Event not found');
    if (obj.syncStatus !== 'synced') throw moveError('MOVE_NOT_SYNCED');
    if (input.etag && normalizeEtag(input.etag) !== normalizeEtag(obj.etag)) throw moveError('MOVE_SOURCE_CHANGED');
    if (isMeeting(obj.rawIcs)) throw moveError('MOVE_MEETING');
    const cachedTarget = db
      .select({ id: calendarObjects.id })
      .from(calendarObjects)
      .where(and(eq(calendarObjects.calendarId, target.id), eq(calendarObjects.uid, uid)))
      .get();
    if (cachedTarget) throw moveError('MOVE_TARGET_EXISTS');

    const client = getClient(account, options);
    let original;
    try {
      original = await client.getObject(obj.href);
    } catch (err) {
      if (err instanceof CaldavNotFoundError) throw moveError('MOVE_SOURCE_CHANGED');
      throw err;
    }
    // Without a version the source could not be deleted conditionally.
    const sourceEtag = normalizeEtag(original.etag);
    if (!sourceEtag || sourceEtag !== normalizeEtag(obj.etag)) throw moveError('MOVE_SOURCE_CHANGED');

    // The same UID may be stored under another file name, which If-None-Match cannot detect.
    const taken = new Set<string>();
    try {
      await checkRemoteDuplicates(db, client, target, taken);
    } catch {
      throw moveError('MOVE_TARGET_UNVERIFIED');
    }
    if (taken.has(uid)) throw moveError('MOVE_TARGET_EXISTS');

    const href = moveHref(target.href, uid);
    const removeCopy = async (etag: string | null): Promise<boolean> => {
      if (!etag) return false;
      try {
        await client.deleteObject(href, { ifMatch: etag });
        return true;
      } catch {
        return false;
      }
    };

    let created;
    try {
      created = await client.putObject(href, original.rawIcs, { ifNoneMatch: true });
    } catch (err) {
      if (err instanceof CaldavPreconditionError) throw moveError('MOVE_TARGET_EXISTS');
      // An interrupted write may still have been stored. Never delete what was not confirmed as ours.
      throw moveError(err instanceof CaldavAuthError || await resourceState(client, href) === 'missing'
        ? 'MOVE_TARGET_REFUSED' : 'MOVE_UNCONFIRMED');
    }

    const contents = (ics: string) => JSON.stringify(parseCalendarObject(ics, source.timezone ?? 'UTC').events);
    let copy;
    try {
      const saved = await client.getObject(href);
      if (contents(saved.rawIcs) === contents(original.rawIcs)) copy = saved;
    } catch {
      // Handled below: an unreadable copy is not a confirmed one.
    }
    if (!copy) throw moveError(await removeCopy(created.etag) ? 'MOVE_TARGET_REFUSED' : 'MOVE_UNCONFIRMED');

    const saveCopy = () => upsertCalendarObjectWithProjection(db, {
      calendarId: target.id,
      href,
      etag: copy.etag,
      rawIcs: copy.rawIcs,
      calendarTimezone: target.timezone ?? 'UTC',
      syncStatus: 'synced',
    });

    try {
      await client.deleteObject(obj.href, { ifMatch: sourceEtag });
    } catch (err) {
      const changed = err instanceof CaldavPreconditionError;
      const state = await resourceState(client, obj.href);
      if (state !== 'missing') {
        // After a timeout the server may still finish the delete, so only a clear refusal is undone.
        if (state === 'present' && (changed || err instanceof CaldavAuthError) && await removeCopy(copy.etag)) {
          throw moveError(changed ? 'MOVE_SOURCE_CHANGED' : 'MOVE_SOURCE_REFUSED');
        }
        saveCopy();
        throw moveError('MOVE_PARTIAL');
      }
    }

    const stored = saveCopy();
    db.delete(calendarObjects).where(eq(calendarObjects.id, obj.id)).run();
    return { objectId: stored.objectId, uid: stored.uid, etag: stored.etag, calendarId: target.id };
  });
}
