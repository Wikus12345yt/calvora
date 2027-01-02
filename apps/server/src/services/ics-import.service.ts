import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, inArray } from 'drizzle-orm';
import ICAL from 'ical.js';
import type { IcsImportConfirmRequest, IcsImportPreview, IcsImportResult } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendarObjects, calendars, sessions, type AccountRow, type CalendarRow,
  type SessionRow } from '../db/schema.js';
import { CaldavError } from '../caldav/errors.js';
import { readImportResources, type ImportResource } from '../ics/import.js';
import { AppError, BadGatewayError, NotFoundError, UnauthorizedError } from './errors.js';
import { upsertCalendarObjectWithProjection } from './projection.js';
import { createClientForAccount, queueCalendarWrite, type ICaldavClient,
  type SyncAccountOptions } from './sync.service.js';

type WriteOptions = Pick<SyncAccountOptions, 'appSecret' | 'clientFactory'>;
const PREVIEW_TTL_MS = 10 * 60_000;

function destination(db: Db, accountId: string, calendarId: string): CalendarRow {
  const result = db.select().from(calendars).where(and(
    eq(calendars.id, calendarId), eq(calendars.accountId, accountId),
  )).get();
  if (!result) throw new NotFoundError('Calendar not found');
  if (result.readOnly) throw new AppError(403, 'CALENDAR_READ_ONLY', 'This calendar is read-only.');
  return result;
}

function checkSupport(calendar: Pick<CalendarRow, 'supportsVevent' | 'supportsVtodo'>, resources: ImportResource[]) {
  if (resources.some(({ item }) => item.componentType === 'VEVENT'
    ? !calendar.supportsVevent : !calendar.supportsVtodo)) {
    throw new AppError(409, 'IMPORT_UNSUPPORTED_COMPONENT',
      'The selected calendar does not support all items in this file. Select another calendar.');
  }
}

function cachedDuplicates(db: Db, calendarId: string, resources: ImportResource[]): Set<string> {
  const rows = db.select({ uid: calendarObjects.uid }).from(calendarObjects).where(and(
    eq(calendarObjects.calendarId, calendarId),
    inArray(calendarObjects.uid, resources.map(resource => resource.item.uid)),
  )).all();
  return new Set(rows.map(row => row.uid));
}

// A stateless preview stores neither uploaded calendar data nor a second copy of credentials.
// The signed skip mask prevents a previously skipped duplicate from becoming a new write
// when the existing object disappears between preview and confirmation.
function signPreview(secret: string, session: SessionRow, calendar: CalendarRow,
  ics: string, expiry: number, skipped: string): string {
  const payload = JSON.stringify(['calvora/ics-import/v1', session.id, session.accountId,
    calendar.id, calendar.href, calendar.timezone, expiry, skipped, ics]);
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${expiry}.${skipped}.${signature}`;
}

function verifyPreview(secret: string, session: SessionRow, calendar: CalendarRow,
  input: IcsImportConfirmRequest, count: number): string {
  const match = /^(\d{13})\.([01]{1,100})\.([A-Za-z0-9_-]{43})$/.exec(input.previewToken);
  if (match) {
    const expiry = Number(match[1]);
    const skipped = match[2]!;
    const expected = signPreview(secret, session, calendar, input.ics, expiry, skipped);
    const supplied = Buffer.from(input.previewToken);
    const valid = Buffer.from(expected);
    if (expiry > Date.now() && skipped.length === count && supplied.length === valid.length &&
        timingSafeEqual(supplied, valid)) return skipped;
  }
  throw new AppError(409, 'IMPORT_PREVIEW_STALE', 'This preview has expired or changed. Preview the file again.');
}

export function previewIcsImport(db: Db, session: SessionRow, calendarId: string,
  ics: string, secret: string): IcsImportPreview {
  const calendar = destination(db, session.accountId, calendarId);
  const resources = readImportResources(ics, calendar.timezone ?? 'UTC');
  checkSupport(calendar, resources);
  const existing = cachedDuplicates(db, calendar.id, resources);
  const skipped = resources.map(({ item }) => existing.has(item.uid) ? '1' : '0').join('');
  const expiry = Math.min(session.expiresAt, Date.now() + PREVIEW_TTL_MS);
  return {
    previewToken: signPreview(secret, session, calendar, ics, expiry, skipped),
    items: resources.map(({ item }) => ({ ...item, status: existing.has(item.uid) ? 'duplicate' : 'ready' })),
  };
}

function remoteUid(rawIcs: string): { uid: string; type: string } {
  try {
    const root = ICAL.Component.fromString(rawIcs);
    const entries = root.getAllSubcomponents().filter(component => component.name !== 'vtimezone');
    const first = entries[0];
    const uid = first?.getFirstPropertyValue('uid');
    if (root.name === 'vcalendar' && first && typeof uid === 'string' && uid &&
        entries.every(entry => entry.name === first.name && entry.getAllProperties('uid').length === 1 &&
          entry.getFirstPropertyValue('uid') === uid)) {
      return { uid, type: first.name.toUpperCase() };
    }
  } catch {
    // An unverifiable upstream object must not be treated as an empty collection.
  }
  throw new BadGatewayError('Cannot verify all existing calendar objects. Synchronize before importing.');
}

export async function checkRemoteDuplicates(db: Db, client: ICaldavClient, calendar: CalendarRow,
  duplicates: Set<string>) {
  const refs = await client.listObjectEtags(calendar.href);
  if (refs.length > 10_000) throw new AppError(409, 'IMPORT_COLLECTION_TOO_LARGE',
    'Duplicate checking supports calendars with up to 10,000 saved resources.');
  const cached = db.select({ href: calendarObjects.href, uid: calendarObjects.uid,
    etag: calendarObjects.etag, status: calendarObjects.syncStatus }).from(calendarObjects)
    .where(eq(calendarObjects.calendarId, calendar.id)).all();
  const byHref = new Map(cached.map(row => [row.href, row]));
  const pending: string[] = [];
  for (const ref of refs) {
    const row = byHref.get(ref.href);
    if (row && row.status === 'synced' && ref.etag && row.etag === ref.etag) duplicates.add(row.uid);
    else pending.push(ref.href);
  }
  if (pending.length > 1000) throw new AppError(409, 'IMPORT_SYNC_REQUIRED',
    'Too many changes since the last sync. Synchronize and preview the file again.');
  for (let offset = 0; offset < pending.length; offset += 50) {
    const batch = pending.slice(offset, offset + 50);
    const remaining = new Set(batch);
    const objects = await client.multigetObjects(calendar.href, batch);
    for (const object of objects) {
      if (!remaining.delete(object.href)) throw new BadGatewayError('Unexpected calendar data during duplicate checking.');
      duplicates.add(remoteUid(object.rawIcs).uid);
    }
    if (remaining.size) throw new BadGatewayError('Incomplete duplicate check. Synchronize before importing.');
  }
}

function sessionActive(db: Db, session: SessionRow): boolean {
  return Boolean(db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.id, session.id), eq(sessions.accountId, session.accountId),
    gt(sessions.expiresAt, Date.now()),
  )).get());
}

export function confirmIcsImport(db: Db, account: AccountRow, session: SessionRow,
  calendarId: string, input: IcsImportConfirmRequest, options: WriteOptions): Promise<IcsImportResult> {
  return queueCalendarWrite(db, account.id, async () => {
    if (session.accountId !== account.id || !sessionActive(db, session)) throw new UnauthorizedError();
    const calendar = destination(db, account.id, calendarId);
    const resources = readImportResources(input.ics, calendar.timezone ?? 'UTC');
    const mask = verifyPreview(options.appSecret, session, calendar, input, resources.length);
    checkSupport(calendar, resources);
    const duplicates = cachedDuplicates(db, calendar.id, resources);
    resources.forEach(({ item }, index) => {
      if (mask[index] === '1') duplicates.add(item.uid);
    });
    if (resources.every(({ item }) => duplicates.has(item.uid))) {
      return { items: resources.map(({ item }) => ({ ...item, status: 'duplicate' as const })) };
    }

    const client = createClientForAccount(account, options.appSecret, options.clientFactory);
    const collections = await client.listCalendars(account.calendarHomeUrl);
    const live = collections.find(row => row.href === calendar.href);
    if (!live) throw new AppError(409, 'IMPORT_CALENDAR_MISSING', 'The destination is no longer available.');
    if (live.readOnly) throw new AppError(403, 'CALENDAR_READ_ONLY', 'This calendar is now read-only.');
    checkSupport(live, resources);
    await checkRemoteDuplicates(db, client, calendar, duplicates);
    if (!sessionActive(db, session)) throw new UnauthorizedError();

    const items: IcsImportResult['items'] = [];
    let stopped = false;
    for (const { item, rawIcs } of resources) {
      if (duplicates.has(item.uid)) {
        items.push({ ...item, status: 'duplicate' });
        continue;
      }
      if (stopped || !sessionActive(db, session)) {
        items.push({ ...item, status: 'skipped', message: 'Import stopped before this item was sent.' });
        stopped = true;
        continue;
      }
      // Imported UIDs are data, never DAV URL segments. A conditional create cannot
      // replace an existing resource, even if another client writes after preflight.
      const href = `${calendar.href.replace(/\/?$/, '/')}${randomUUID()}.ics`;
      let accepted = false;
      try {
        const created = await client.putObject(href, rawIcs, { ifNoneMatch: true });
        accepted = true;
        if (created.href !== href) throw new Error('Unexpected DAV write target');
        // Servers can normalize calendar content. Cache the actual saved resource,
        // not an assumed copy of the input paired with the remote ETag.
        const saved = await client.getObject(href);
        const identity = remoteUid(saved.rawIcs);
        if (saved.href !== href || !saved.etag || identity.uid !== item.uid ||
            identity.type !== item.componentType) throw new Error('Unexpected DAV readback');
        upsertCalendarObjectWithProjection(db, {
          calendarId: calendar.id, href, rawIcs: saved.rawIcs, etag: saved.etag,
          calendarTimezone: calendar.timezone ?? 'UTC',
        });
        items.push({ ...item, status: 'imported' });
      } catch (error) {
        const rejected = !accepted && error instanceof CaldavError &&
          error.statusCode >= 400 && error.statusCode < 500;
        items.push(rejected
          ? { ...item, status: 'failed', message: 'The server rejected this create. No overwrite was attempted.' }
          : { ...item, status: 'unconfirmed', message: 'The server may have saved this item. Synchronize before retrying.' });
        // Never retry an ambiguous create or compensate by deleting successful writes.
        stopped = true;
      }
    }
    return { items };
  });
}
