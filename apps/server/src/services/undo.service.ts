import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { UndoResult } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendarObjects, calendars, type AccountRow } from '../db/schema.js';
import { CaldavNotFoundError, CaldavPreconditionError } from '../caldav/errors.js';
import type { PutObjectResult } from '../caldav/types.js';
import { normalizeEtag } from '../caldav/xml-parser.js';
import { isMeeting, sameContent } from '../ics/compare.js';
import { createClientForAccount, queueCalendarWrite, type ICaldavClient } from './sync.service.js';
import { upsertCalendarObjectWithProjection } from './projection.js';
import type { ServiceClientOptions } from './event.service.js';
import { AppError, NotFoundError, ValidationError } from './errors.js';

/** Longer than the notice in the web, so a slow or failed attempt can still be repeated. */
export const UNDO_TTL_MS = 2 * 60_000;
export const MAX_UNDO_PER_ACCOUNT = 20;
const MAX_ENTRY_CHARS = 1024 * 1024;
const MAX_TOTAL_CHARS = 16 * 1024 * 1024;

type ObjectRow = typeof calendarObjects.$inferSelect;
interface UndoEntry {
  accountId: string;
  calendarId: string;
  href: string;
  rawIcs: string;
  /** Version left by the delete; null when the whole resource was deleted. */
  etag: string | null;
  expiry: NodeJS.Timeout;
  result?: UndoResult;
}

const stores = new WeakMap<Db, Map<string, UndoEntry>>();

function forget(store: Map<string, UndoEntry>, token: string) {
  clearTimeout(store.get(token)?.expiry);
  store.delete(token);
}

/**
 * Call after a confirmed delete and spread the result into the response. `previous` is the row read
 * before it and `expectedEtag` the version that was matched. `saved` is the result of the PUT that
 * removed only some occurrences, or null when the whole resource was deleted.
 * Returns nothing when the previous version cannot be restored safely.
 */
export function offerUndo(
  db: Db,
  accountId: string,
  previous: ObjectRow,
  expectedEtag: string | null,
  saved: PutObjectResult | null,
): { undoToken?: string } {
  const { rawIcs, calendarId, href } = previous;
  // The cached text is the deleted version only if it is settled and its own ETag was matched.
  if (previous.syncStatus !== 'synced' || !previous.etag ||
      normalizeEtag(previous.etag) !== normalizeEtag(expectedEtag)) return {};
  if (saved && (!saved.etag || saved.etagUncertain)) return {};
  if (rawIcs.length > MAX_ENTRY_CHARS) return {};
  try {
    if (isMeeting(rawIcs)) return {};
  } catch {
    return {};
  }

  const store = stores.get(db) ?? new Map<string, UndoEntry>();
  stores.set(db, store);
  const token = crypto.randomBytes(24).toString('base64url');
  const expiry = setTimeout(() => store.delete(token), UNDO_TTL_MS);
  expiry.unref();
  store.set(token, { accountId, calendarId, href, rawIcs, etag: saved?.etag ?? null, expiry });

  // Maps keep insertion order, so the oldest entries go first.
  const own = [...store].filter(([, entry]) => entry.accountId === accountId);
  for (const [old] of own.slice(0, -MAX_UNDO_PER_ACCOUNT)) forget(store, old);
  let total = [...store.values()].reduce((sum, entry) => sum + entry.rawIcs.length, 0);
  for (const [old, entry] of store) {
    if (total <= MAX_TOTAL_CHARS) break;
    total -= entry.rawIcs.length;
    forget(store, old);
  }
  return { undoToken: token };
}

/** The write may have been stored although its response was lost. */
async function findRestored(client: ICaldavClient, entry: UndoEntry) {
  try {
    const remote = await client.getObject(entry.href);
    return remote.rawIcs === entry.rawIcs || sameContent(remote.rawIcs, entry.rawIcs) ? remote : null;
  } catch (err) {
    if (err instanceof CaldavNotFoundError) return null;
    throw err;
  }
}

export async function undoDelete(
  db: Db,
  account: AccountRow,
  token: string,
  options: ServiceClientOptions,
): Promise<UndoResult> {
  const store = stores.get(db);
  const entry = store?.get(token);
  // Another account's token looks exactly like an expired one.
  if (!store || !entry || entry.accountId !== account.id) {
    throw new AppError(410, 'UNDO_EXPIRED', 'This deletion can no longer be undone.');
  }

  return queueCalendarWrite(db, account.id, async () => {
    // A repeated request reports the first result and never writes again.
    if (entry.result) return entry.result;
    const changed = () => {
      forget(store, token);
      return new AppError(409, 'UNDO_CHANGED', 'The item changed on the server after it was deleted. Nothing was restored.');
    };

    const calendar = db.select().from(calendars)
      .where(and(eq(calendars.id, entry.calendarId), eq(calendars.accountId, account.id))).get();
    if (!calendar) throw new NotFoundError('Calendar not found');
    if (calendar.readOnly) throw new ValidationError('Calendar is read-only');
    const cached = () => db.select().from(calendarObjects)
      .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.href, entry.href))).get();
    // A conflict holds an edit that exists nowhere else.
    if (cached()?.syncStatus === 'conflict') throw changed();

    const client = options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);
    let saved: { etag: string | null; rawIcs: string };
    try {
      const put = await client.putObject(entry.href, entry.rawIcs,
        entry.etag ? { ifMatch: entry.etag } : { ifNoneMatch: true });
      saved = { etag: put.etag, rawIcs: entry.rawIcs };
      if (!put.etag || put.etagUncertain) saved = await client.getObject(entry.href).catch(() => saved);
    } catch (err) {
      if (!(err instanceof CaldavPreconditionError)) throw err;
      const restored = await findRestored(client, entry);
      if (!restored) throw changed();
      saved = restored;
    }

    const current = cached();
    // An edit sent during the restore may have become a conflict, which the user has to settle.
    const { objectId, uid, componentType } = current?.syncStatus === 'conflict'
      ? { ...current, objectId: current.id }
      : upsertCalendarObjectWithProjection(db, {
        calendarId: calendar.id,
        href: entry.href,
        etag: saved.etag,
        rawIcs: saved.rawIcs,
        calendarTimezone: calendar.timezone ?? 'UTC',
        syncStatus: 'synced',
      });
    entry.result = {
      restored: true, componentType: componentType as UndoResult['componentType'],
      objectId, calendarId: calendar.id, uid, etag: saved.etag,
    };
    entry.rawIcs = '';
    return entry.result;
  });
}
