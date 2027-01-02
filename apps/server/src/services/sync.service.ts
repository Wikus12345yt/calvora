import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { SyncResultDto } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { accounts, calendarObjects, calendars, type AccountRow, type CalendarRow } from '../db/schema.js';
import { CaldavClient } from '../caldav/client.js';
import { CaldavAuthError } from '../caldav/errors.js';
import type {
  CaldavCredentials,
  CaldavDiscoveryResult,
  PutObjectResult,
  RemoteCalendar,
  RemoteObjectData,
  RemoteObjectRef,
  SyncCollectionResult,
} from '../caldav/types.js';
import { decryptSecret } from '../crypto/credentials.js';
import { upsertCalendarObjectWithProjection } from './projection.js';

export interface ICaldavClient {
  discover(): Promise<CaldavDiscoveryResult>;
  listCalendars(calendarHomeUrl: string): Promise<RemoteCalendar[]>;
  createCalendar(href: string, displayName: string): Promise<void>;
  renameCalendar(href: string, displayName: string): Promise<void>;
  getCollectionSyncMeta(calendarHref: string): Promise<{ ctag: string | null; syncToken: string | null }>;
  listObjectEtags(calendarHref: string): Promise<RemoteObjectRef[]>;
  syncCollection(calendarHref: string, syncToken: string): Promise<SyncCollectionResult>;
  multigetObjects(calendarHref: string, hrefs: string[]): Promise<RemoteObjectData[]>;
  getObject(href: string): Promise<RemoteObjectData>;
  putObject(
    href: string,
    icsBody: string,
    options?: { ifMatch?: string | null; ifNoneMatch?: boolean },
  ): Promise<PutObjectResult>;
  deleteObject(href: string, options?: { ifMatch?: string | null }): Promise<void>;
}

export type CaldavClientFactory = (credentials: CaldavCredentials) => ICaldavClient;

export const defaultCaldavClientFactory: CaldavClientFactory = (credentials) =>
  new CaldavClient(credentials);

const MULTIGET_BATCH_SIZE = 50;
const DEFAULT_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4'];

export function createClientForAccount(
  account: AccountRow,
  appSecret: string,
  clientFactory: CaldavClientFactory = defaultCaldavClientFactory,
): ICaldavClient {
  const password = decryptSecret(
    {
      ciphertext: account.encryptedPassword,
      iv: account.passwordIv,
      tag: account.passwordTag,
    },
    appSecret,
  );
  return clientFactory({
    serverUrl: account.serverUrl,
    username: account.username,
    password,
  });
}

function normalizeColor(raw: string | null | undefined, index: number): string {
  if (raw) {
    const trimmed = raw.trim();
    const hexMatch = trimmed.match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
    if (hexMatch) {
      return `#${hexMatch[1]!.toLowerCase()}`;
    }
  }
  return DEFAULT_COLORS[index % DEFAULT_COLORS.length]!;
}

export interface SyncAccountOptions {
  calendarId?: string;
  forceFull?: boolean;
  appSecret: string;
  clientFactory?: CaldavClientFactory;
  client?: ICaldavClient;
}

function upsertCalendarsFromRemote(
  db: Db,
  accountId: string,
  remoteCalendars: RemoteCalendar[],
): CalendarRow[] {
  const now = Date.now();
  const existingRows = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    .all();
  const byHref = new Map(existingRows.map((row) => [row.href, row]));
  const remoteHrefs = new Set(remoteCalendars.map((c) => c.href));

  db.transaction((tx) => {
    for (let i = 0; i < remoteCalendars.length; i += 1) {
      const remote = remoteCalendars[i]!;
      const existing = byHref.get(remote.href);
      if (existing) {
        tx.update(calendars)
          .set({
            displayName: remote.displayName,
            description: remote.description,
            timezone: remote.timezone ?? existing.timezone,
            supportsVevent: remote.supportsVevent,
            supportsVtodo: remote.supportsVtodo,
            readOnly: remote.readOnly,
            updatedAt: now,
          })
          .where(eq(calendars.id, existing.id))
          .run();
      } else {
        tx.insert(calendars)
          .values({
            id: crypto.randomUUID(),
            accountId,
            href: remote.href,
            displayName: remote.displayName,
            color: normalizeColor(remote.color, i),
            description: remote.description,
            timezone: remote.timezone ?? 'UTC',
            supportsVevent: remote.supportsVevent,
            supportsVtodo: remote.supportsVtodo,
            readOnly: remote.readOnly,
            visible: true,
            ctag: null,
            syncToken: null,
            lastSyncedAt: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
    }

    for (const existing of existingRows) {
      if (!remoteHrefs.has(existing.href)) {
        tx.delete(calendars).where(eq(calendars.id, existing.id)).run();
      }
    }
  });

  return db.select().from(calendars).where(eq(calendars.accountId, accountId)).all();
}

async function fetchAndUpsertBatch(
  db: Db,
  client: ICaldavClient,
  calendar: CalendarRow,
  hrefs: string[],
): Promise<number> {
  if (hrefs.length === 0) return 0;
  let updated = 0;

  for (let i = 0; i < hrefs.length; i += MULTIGET_BATCH_SIZE) {
    const batch = hrefs.slice(i, i + MULTIGET_BATCH_SIZE);
    const objects = await client.multigetObjects(calendar.href, batch);
    for (const obj of objects) {
      if (!obj.rawIcs.trim()) continue;
      try {
        upsertCalendarObjectWithProjection(db, {
          calendarId: calendar.id,
          href: obj.href,
          etag: obj.etag,
          rawIcs: obj.rawIcs,
          calendarTimezone: calendar.timezone ?? 'UTC',
          syncStatus: 'synced',
        });
        updated += 1;
      } catch {
        // Skip non-VEVENT/VTODO or malformed calendar resources without aborting sync
      }
    }
  }

  return updated;
}

async function syncSingleCalendar(
  db: Db,
  client: ICaldavClient,
  calendar: CalendarRow,
  remoteInfo: RemoteCalendar | undefined,
  forceFull: boolean,
): Promise<{ updated: number; deleted: number }> {
  const now = Date.now();
  const localObjects = db
    .select()
    .from(calendarObjects)
    .where(eq(calendarObjects.calendarId, calendar.id))
    .all();
  const localByHref = new Map(localObjects.map((o) => [o.href, o]));

  // Strategy 1: RFC 6578 sync-collection when we have a prior syncToken
  if (calendar.syncToken && !forceFull) {
    try {
      const syncRes = await client.syncCollection(calendar.href, calendar.syncToken);
      const toFetch: string[] = [];
      const toDeleteIds: string[] = [];

      for (const delHref of syncRes.deletedHrefs) {
        const existing = localByHref.get(delHref);
        if (existing && existing.syncStatus !== 'conflict') {
          toDeleteIds.push(existing.id);
        }
      }

      for (const ch of syncRes.changed) {
        const existing = localByHref.get(ch.href);
        if (existing?.syncStatus === 'conflict') continue;
        if (!existing || existing.etag !== ch.etag) {
          toFetch.push(ch.href);
        }
      }

      if (toDeleteIds.length > 0) {
        db.delete(calendarObjects).where(inArray(calendarObjects.id, toDeleteIds)).run();
      }

      const updated = await fetchAndUpsertBatch(db, client, calendar, toFetch);

      db.update(calendars)
        .set({
          ctag: remoteInfo?.ctag ?? calendar.ctag,
          syncToken: syncRes.syncToken ?? calendar.syncToken,
          lastSyncedAt: now,
          updatedAt: now,
        })
        .where(eq(calendars.id, calendar.id))
        .run();

      return { updated, deleted: toDeleteIds.length };
    } catch (err) {
      if (err instanceof CaldavAuthError) {
        throw err;
      }
      // Expired or unsupported sync-token: fall back to ctag/etag full diff
    }
  }

  // Strategy 2: CTag check -> ETag listing diff -> Multiget
  let remoteCtag = remoteInfo?.ctag ?? null;
  let remoteSyncToken = remoteInfo?.syncToken ?? null;
  if (!remoteInfo) {
    const meta = await client.getCollectionSyncMeta(calendar.href);
    remoteCtag = meta.ctag;
    remoteSyncToken = meta.syncToken;
  }

  if (!forceFull && remoteCtag && calendar.ctag && remoteCtag === calendar.ctag) {
    db.update(calendars)
      .set({
        syncToken: remoteSyncToken ?? calendar.syncToken,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(calendars.id, calendar.id))
      .run();
    return { updated: 0, deleted: 0 };
  }

  const remoteMetas = await client.listObjectEtags(calendar.href);
  const remoteByHref = new Map(remoteMetas.map((m) => [m.href, m]));

  const toDeleteIds: string[] = [];
  for (const local of localObjects) {
    if (!remoteByHref.has(local.href) && local.syncStatus !== 'conflict') {
      toDeleteIds.push(local.id);
    }
  }

  const toFetch: string[] = [];
  for (const remote of remoteMetas) {
    const existing = localByHref.get(remote.href);
    // A full refresh bypasses ETags, not the user's pending conflict decision.
    if (existing?.syncStatus === 'conflict') continue;
    if (forceFull || !existing || existing.etag !== remote.etag) {
      toFetch.push(remote.href);
    }
  }

  if (toDeleteIds.length > 0) {
    db.delete(calendarObjects).where(inArray(calendarObjects.id, toDeleteIds)).run();
  }

  const updated = await fetchAndUpsertBatch(db, client, calendar, toFetch);

  db.update(calendars)
    .set({
      ctag: remoteCtag,
      syncToken: remoteSyncToken,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(calendars.id, calendar.id))
    .run();

  return { updated, deleted: toDeleteIds.length };
}

// Run once before accepting requests. No sync from the previous process can
// still finish, but its last successful timestamp and sync tokens remain valid.
export function recoverInterruptedSyncs(db: Db): number {
  return db.update(accounts)
    .set({
      lastSyncStatus: 'error',
      lastSyncError: 'Sync was interrupted by a server restart. Please retry.',
      updatedAt: Date.now(),
    })
    .where(eq(accounts.lastSyncStatus, 'syncing'))
    .run().changes;
}

// Collection writes and discovery must run in order: a stale calendar list could
// otherwise undo a rename or delete a newly created calendar from the cache.
interface PendingOperation<T = unknown> {
  result: Promise<T>;
  sharedSync?: Promise<SyncResultDto>;
}
const queues = new WeakMap<Db, Map<string, PendingOperation>>();

function enqueueAccountOperation<T>(
  db: Db,
  accountId: string,
  run: () => Promise<T>,
): PendingOperation<T> {
  const queue = queues.get(db) ?? new Map<string, PendingOperation>();
  queues.set(db, queue);
  const previous = queue.get(accountId);
  const work = previous ? previous.result.then(run, run) : run();
  const result = work.finally(() => {
    if (queue.get(accountId)?.result === result) queue.delete(accountId);
  });
  const pending = { result };
  queue.set(accountId, pending);
  return pending;
}

export function queueCalendarWrite<T>(db: Db, accountId: string, write: () => Promise<T>): Promise<T> {
  return enqueueAccountOperation(db, accountId, write).result;
}

export function syncAccount(
  db: Db,
  accountId: string,
  options: SyncAccountOptions,
): Promise<SyncResultDto> {
  // Only consecutive equivalent refreshes may share a result. A login has its
  // own credentials, and a write between refreshes requires a new discovery.
  const shareable = !options.client && !options.calendarId && !options.forceFull;
  const previous = queues.get(db)?.get(accountId)?.sharedSync;
  if (shareable && previous) return previous;

  const pending = enqueueAccountOperation(db, accountId, () => runAccountSync(db, accountId, options));
  if (shareable) pending.sharedSync = pending.result;
  return pending.result;
}

async function runAccountSync(
  db: Db,
  accountId: string,
  options: SyncAccountOptions,
): Promise<SyncResultDto> {
  const startedAt = Date.now();
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }

  const client =
    options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);

  db.update(accounts)
    .set({ lastSyncStatus: 'syncing', lastSyncError: null, updatedAt: startedAt })
    .where(eq(accounts.id, accountId))
    .run();

  try {
    const remoteCalendars = await client.listCalendars(account.calendarHomeUrl);
    const remoteByHref = new Map(remoteCalendars.map((c) => [c.href, c]));
    const localCalendars = upsertCalendarsFromRemote(db, accountId, remoteCalendars);

    const targets = options.calendarId
      ? localCalendars.filter((c) => c.id === options.calendarId)
      : localCalendars;

    let updatedObjects = 0;
    let deletedObjects = 0;

    for (const cal of targets) {
      const res = await syncSingleCalendar(
        db,
        client,
        cal,
        remoteByHref.get(cal.href),
        Boolean(options.forceFull),
      );
      updatedObjects += res.updated;
      deletedObjects += res.deleted;
    }

    const finishedAt = Date.now();
    const accountCalIds = localCalendars.map((c) => c.id);
    const conflictsCount =
      accountCalIds.length === 0
        ? 0
        : db
            .select({ id: calendarObjects.id })
            .from(calendarObjects)
            .where(
              and(
                inArray(calendarObjects.calendarId, accountCalIds),
                eq(calendarObjects.syncStatus, 'conflict'),
              ),
            )
            .all().length;

    db.update(accounts)
      .set({
        lastSyncAt: finishedAt,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        updatedAt: finishedAt,
      })
      .where(eq(accounts.id, accountId))
      .run();

    return {
      syncedCalendars: targets.length,
      updatedObjects,
      deletedObjects,
      conflictsCount,
      syncedAt: finishedAt,
      durationMs: finishedAt - startedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown sync error';
    db.update(accounts)
      .set({
        lastSyncStatus: 'error',
        lastSyncError: message,
        updatedAt: Date.now(),
      })
      .where(eq(accounts.id, accountId))
      .run();
    throw err;
  }
}
