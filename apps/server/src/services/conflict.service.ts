import crypto from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ConflictDto, ConflictVersion, ResolveConflictRequest } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendarObjects, calendars, type AccountRow, type CalendarRow } from '../db/schema.js';
import { CaldavError, CaldavPreconditionError } from '../caldav/errors.js';
import { compareVersions, isMeeting, readVersion, replaceUid, sameContent } from '../ics/compare.js';
import { parseCalendarObject } from '../ics/parser.js';
import { createClientForAccount, queueCalendarWrite, type ICaldavClient } from './sync.service.js';
import { markObjectConflict, sha256Hex, upsertCalendarObjectWithProjection } from './projection.js';
import type { ServiceClientOptions } from './event.service.js';
import { EtagConflictError, NotFoundError, ValidationError } from './errors.js';

type ObjectRow = typeof calendarObjects.$inferSelect;
interface RemoteCopy {
  etag: string | null;
  rawIcs: string;
}

/** Null only when the server confirms that the object is gone. Any other failure is thrown. */
async function readRemote(client: ICaldavClient, href: string): Promise<RemoteCopy | null> {
  try {
    const { etag, rawIcs } = await client.getObject(href);
    return { etag, rawIcs };
  } catch (err) {
    if (err instanceof CaldavError && err.statusCode === 404) return null;
    throw err;
  }
}

function tryReadVersion(rawIcs: string | null, timezone: string): ConflictVersion | null {
  if (!rawIcs) return null;
  try {
    return readVersion(rawIcs, timezone);
  } catch {
    return null;
  }
}

/**
 * A conflict without a remote copy means either a deletion or a failed download, and the
 * stored row cannot tell them apart. Ask the server instead of guessing.
 */
async function findMissingRemote(
  db: Db,
  row: ObjectRow,
  getClient: () => ICaldavClient,
): Promise<{ remote: RemoteCopy | null; state: NonNullable<ConflictDto['remoteState']> }> {
  if (row.conflictRemoteIcs) {
    return { remote: { etag: row.conflictRemoteEtag, rawIcs: row.conflictRemoteIcs }, state: 'present' };
  }
  try {
    const remote = await readRemote(getClient(), row.href);
    if (!remote) return { remote, state: 'deleted' };
    db.update(calendarObjects)
      .set({ conflictRemoteEtag: remote.etag, conflictRemoteIcs: remote.rawIcs })
      .where(and(
        eq(calendarObjects.id, row.id),
        eq(calendarObjects.syncStatus, 'conflict'),
        isNull(calendarObjects.conflictRemoteIcs),
      ))
      .run();
    return { remote, state: 'present' };
  } catch {
    return { remote: null, state: 'unknown' };
  }
}

export async function listConflicts(
  db: Db,
  account: AccountRow,
  options: ServiceClientOptions,
): Promise<ConflictDto[]> {
  const accountCals = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, account.id))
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

  const getClient = () =>
    options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);

  return Promise.all(rows.map(async (row) => {
    const timezone = calById.get(row.calendarId)!.timezone ?? 'UTC';
    const { remote: copy, state } = await findMissingRemote(db, row, getClient);
    const local = tryReadVersion(row.rawIcs, timezone);
    const remote = tryReadVersion(copy?.rawIcs ?? null, timezone);
    return {
      objectId: row.id,
      calendarId: row.calendarId,
      uid: row.uid,
      componentType: row.componentType,
      href: row.href,
      localEtag: row.etag,
      remoteEtag: copy?.etag ?? null,
      localIcs: row.rawIcs,
      remoteIcs: copy?.rawIcs ?? null,
      localSummary: local?.summary ?? null,
      remoteSummary: remote?.summary ?? null,
      detectedAt: row.updatedAt,
      remoteState: state,
      local,
      remote,
      ...(copy && local && remote
        ? compareVersions(row.rawIcs, copy.rawIcs, local, remote)
        : { differences: [], hiddenDifferences: copy !== null }),
    };
  }));
}

/**
 * Save the local version as a new object. The UID is derived from the version itself, so a
 * retry after a lost response finds the first copy instead of creating another one.
 */
async function createCopy(
  db: Db,
  client: ICaldavClient,
  cal: CalendarRow,
  obj: ObjectRow,
): Promise<{ objectId: string; uid: string }> {
  const base = cal.href.endsWith('/') ? cal.href : `${cal.href}/`;
  const attempt = async (uid: string) => {
    const href = `${base}${uid}.ics`;
    const rawIcs = replaceUid(obj.rawIcs, uid);
    let saved: RemoteCopy | null;
    try {
      saved = { rawIcs, etag: (await client.putObject(href, rawIcs, { ifNoneMatch: true })).etag };
    } catch (err) {
      if (!(err instanceof CaldavPreconditionError)) throw err;
      saved = await readRemote(client, href);
      // Edited since the first attempt: it no longer holds this version.
      if (!saved || !sameContent(saved.rawIcs, rawIcs)) return null;
    }
    const { objectId } = upsertCalendarObjectWithProjection(db, {
      calendarId: cal.id,
      href,
      etag: saved.etag,
      rawIcs: saved.rawIcs,
      calendarTimezone: cal.timezone ?? 'UTC',
      syncStatus: 'synced',
    });
    return { objectId, uid };
  };

  const copy = (await attempt(sha256Hex(`${obj.id}\n${obj.rawIcs}`).slice(0, 32)))
    ?? (await attempt(crypto.randomUUID()));
  if (!copy) throw new CaldavError('The server refused to create a copy', 502);
  return copy;
}

interface ResolveResult {
  objectId: string;
  resolution: ResolveConflictRequest['resolution'];
  etag: string | null;
  copy?: { objectId: string; uid: string };
}

export function resolveConflict(
  db: Db,
  account: AccountRow,
  objectId: string,
  input: ResolveConflictRequest,
  options: ServiceClientOptions,
): Promise<ResolveResult> {
  // A second click must see the result of the first one.
  return queueCalendarWrite(db, account.id, () => runResolve(db, account, objectId, input, options));
}

async function runResolve(
  db: Db,
  account: AccountRow,
  objectId: string,
  { resolution }: ResolveConflictRequest,
  options: ServiceClientOptions,
): Promise<ResolveResult> {
  const found = db
    .select({ obj: calendarObjects, cal: calendars })
    .from(calendarObjects)
    .innerJoin(calendars, eq(calendars.id, calendarObjects.calendarId))
    .where(and(eq(calendarObjects.id, objectId), eq(calendars.accountId, account.id)))
    .get();
  if (!found) {
    throw new NotFoundError('Conflicting object not found');
  }
  const { obj, cal } = found;
  if (obj.syncStatus !== 'conflict') {
    throw new ValidationError('Object is not in conflict state');
  }

  const client = options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);
  const changed = (remoteEtag: string | null) =>
    new EtagConflictError({ objectId: obj.id, uid: obj.uid, expectedEtag: obj.conflictRemoteEtag, remoteEtag });

  // The choice applies to the versions that were compared. If the server moved on, compare again.
  const remote = await readRemote(client, obj.href);
  const same = remote && obj.conflictRemoteIcs
    ? remote.rawIcs === obj.conflictRemoteIcs || (remote.etag !== null && remote.etag === obj.conflictRemoteEtag)
    : !remote && !obj.conflictRemoteIcs;
  if (!same) {
    markObjectConflict(db, obj.id, remote?.etag ?? null, remote?.rawIcs ?? null);
    throw changed(remote?.etag ?? null);
  }

  const settle = (version: RemoteCopy | null) => {
    // The item may have been edited or removed while the server was responding.
    const current = db.select().from(calendarObjects).where(eq(calendarObjects.id, obj.id)).get();
    if (current?.syncStatus !== 'conflict' || current.rawIcs !== obj.rawIcs) {
      throw changed(remote?.etag ?? null);
    }
    if (!version) {
      db.delete(calendarObjects).where(eq(calendarObjects.id, obj.id)).run();
      return;
    }
    upsertCalendarObjectWithProjection(db, {
      existingObjectId: obj.id,
      calendarId: cal.id,
      href: obj.href,
      etag: version.etag,
      rawIcs: version.rawIcs,
      calendarTimezone: cal.timezone ?? 'UTC',
      syncStatus: 'synced',
    });
  };

  if (resolution === 'keep_remote') {
    settle(remote);
    return { objectId: obj.id, resolution, etag: remote?.etag ?? null };
  }

  if (resolution === 'keep_both') {
    if (!remote) {
      throw new ValidationError('The item was deleted on the server, so there is only one version to keep.');
    }
    if (isMeeting(obj.rawIcs)) {
      throw new ValidationError('A meeting with participants cannot be duplicated, because the server could send new invitations.');
    }
    // Reject an unreadable server version before creating anything.
    parseCalendarObject(remote.rawIcs, cal.timezone ?? 'UTC');
    // The copy must be safe on the server before the conflict, which still holds it, is settled.
    const copy = await createCopy(db, client, cal, obj);
    settle(remote);
    return { objectId: obj.id, resolution, etag: remote.etag, copy };
  }

  if (remote && !remote.etag) {
    throw new CaldavError('The server did not return an ETag, so its version cannot be replaced safely', 502);
  }
  let etag: string | null;
  try {
    etag = (await client.putObject(obj.href, obj.rawIcs, remote ? { ifMatch: remote.etag } : { ifNoneMatch: true })).etag;
  } catch (err) {
    if (!(err instanceof CaldavPreconditionError)) throw err;
    const latest = await readRemote(client, obj.href);
    markObjectConflict(db, obj.id, latest?.etag ?? null, latest?.rawIcs ?? null);
    throw changed(latest?.etag ?? null);
  }
  settle({ etag, rawIcs: obj.rawIcs });
  return { objectId: obj.id, resolution, etag };
}
