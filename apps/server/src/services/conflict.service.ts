import { and, eq, inArray } from 'drizzle-orm';
import type { ConflictDto, ResolveConflictRequest } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendarObjects, calendars, type AccountRow } from '../db/schema.js';
import { parseCalendarObject } from '../ics/parser.js';
import { createClientForAccount } from './sync.service.js';
import { upsertCalendarObjectWithProjection } from './projection.js';
import type { ServiceClientOptions } from './event.service.js';
import { NotFoundError, ValidationError } from './errors.js';

function extractSummaryFromIcs(rawIcs: string | null, timezone: string): string | null {
  if (!rawIcs) return null;
  try {
    const parsed = parseCalendarObject(rawIcs, timezone);
    if (parsed.componentType === 'VEVENT') return parsed.events[0]?.summary ?? null;
    return parsed.todo?.summary ?? null;
  } catch {
    return null;
  }
}

export function listConflicts(db: Db, accountId: string): ConflictDto[] {
  const accountCals = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    .all();
  if (accountCals.length === 0) return [];
  const calById = new Map(accountCals.map((c) => [c.id, c]));

  const rows = db
    .select()
    .from(calendarObjects)
    .where(
      and(
        inArray(calendarObjects.calendarId, accountCals.map((c) => c.id)),
        eq(calendarObjects.syncStatus, 'conflict'),
      ),
    )
    .all();

  return rows.map((row) => {
    const cal = calById.get(row.calendarId)!;
    return {
      objectId: row.id,
      calendarId: row.calendarId,
      uid: row.uid,
      componentType: row.componentType as 'VEVENT' | 'VTODO',
      href: row.href,
      localEtag: row.etag,
      remoteEtag: row.conflictRemoteEtag,
      localIcs: row.rawIcs,
      remoteIcs: row.conflictRemoteIcs,
      localSummary: extractSummaryFromIcs(row.rawIcs, cal.timezone ?? 'UTC'),
      remoteSummary: extractSummaryFromIcs(row.conflictRemoteIcs, cal.timezone ?? 'UTC'),
      detectedAt: row.updatedAt,
    };
  });
}

export async function resolveConflict(
  db: Db,
  account: AccountRow,
  objectId: string,
  input: ResolveConflictRequest,
  options: ServiceClientOptions,
): Promise<{ objectId: string; resolution: ResolveConflictRequest['resolution']; etag: string | null }> {
  const accountCals = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, account.id))
    .all();
  const calById = new Map(accountCals.map((c) => [c.id, c]));

  const obj = db.select().from(calendarObjects).where(eq(calendarObjects.id, objectId)).get();
  if (!obj || !calById.has(obj.calendarId)) {
    throw new NotFoundError('Conflicting object not found');
  }
  if (obj.syncStatus !== 'conflict') {
    throw new ValidationError('Object is not in conflict state');
  }

  const cal = calById.get(obj.calendarId)!;
  const client = options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);

  if (input.resolution === 'keep_remote') {
    let remoteIcs = obj.conflictRemoteIcs;
    let remoteEtag = obj.conflictRemoteEtag;
    if (!remoteIcs) {
      const fetched = await client.getObject(obj.href);
      remoteIcs = fetched.rawIcs;
      remoteEtag = fetched.etag;
    }
    upsertCalendarObjectWithProjection(db, {
      existingObjectId: obj.id,
      calendarId: cal.id,
      href: obj.href,
      etag: remoteEtag,
      rawIcs: remoteIcs,
      calendarTimezone: cal.timezone ?? 'UTC',
      syncStatus: 'synced',
      conflictRemoteEtag: null,
      conflictRemoteIcs: null,
    });
    return { objectId: obj.id, resolution: 'keep_remote', etag: remoteEtag };
  }

  // keep_local: push local version with latest remote ETag if known
  const putResult = await client.putObject(obj.href, obj.rawIcs, {
    ifMatch: obj.conflictRemoteEtag,
  });
  let finalEtag = putResult.etag;
  if (!finalEtag) {
    try {
      finalEtag = (await client.getObject(obj.href)).etag;
    } catch {
      finalEtag = obj.conflictRemoteEtag;
    }
  }

  upsertCalendarObjectWithProjection(db, {
    existingObjectId: obj.id,
    calendarId: cal.id,
    href: obj.href,
    etag: finalEtag,
    rawIcs: obj.rawIcs,
    calendarTimezone: cal.timezone ?? 'UTC',
    syncStatus: 'synced',
    conflictRemoteEtag: null,
    conflictRemoteIcs: null,
  });

  return { objectId: obj.id, resolution: 'keep_local', etag: finalEtag };
}
