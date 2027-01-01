import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../app.js';
import { createDatabase, type DatabaseHandle } from '../../db/client.js';
import { accounts, calendarObjects } from '../../db/schema.js';
import { createCalendar, listAccountCalendars, updateCalendarSettings } from '../calendar.service.js';
import type { EnvConfig } from '../../config/env.js';
import { recoverInterruptedSyncs, syncAccount, type ICaldavClient } from '../sync.service.js';
import { CaldavError, CaldavPreconditionError } from '../../caldav/errors.js';
import type {
  CaldavDiscoveryResult,
  PutObjectResult,
  RemoteCalendar,
  RemoteObjectData,
  RemoteObjectRef,
  SyncCollectionResult,
} from '../../caldav/types.js';

const TEST_ENV: EnvConfig = {
  NODE_ENV: 'test',
  PORT: 3001,
  HOST: '127.0.0.1',
  DB_PATH: ':memory:',
  APP_SECRET: 'test-app-secret-for-calvora-unit-tests-1234567890',
  CORS_ORIGIN: 'http://localhost:5173',
  SESSION_TTL_DAYS: 7,
  COOKIE_SECURE: false,
};

interface StoredRemoteObject {
  href: string;
  etag: string;
  rawIcs: string;
}

class InMemoryCaldavServer implements ICaldavClient {
  public calendars: RemoteCalendar[];
  public objects = new Map<string, StoredRemoteObject>();
  public syncTokenSeq = 1;
  public ctagSeq = 1;
  public syncChangesLog: Array<{
    token: string;
    changed: RemoteObjectRef[];
    deletedHrefs: string[];
  }> = [];
  public failNextSyncCollection = false;
  public listEtagsCalls = 0;
  public multigetCalls = 0;
  public syncCollectionCalls = 0;

  constructor(initialCalendars?: RemoteCalendar[]) {
    this.calendars = initialCalendars ?? [
      {
        href: '/testuser/work/',
        displayName: 'Work',
        description: 'Work calendar',
        color: '#3b82f6',
        timezone: 'Europe/Warsaw',
        supportsVevent: true,
        supportsVtodo: true,
        readOnly: false,
        ctag: 'ctag-1',
        syncToken: 'token-1',
      },
    ];
  }

  seedObject(href: string, rawIcs: string, etag?: string): string {
    const nextEtag = etag ?? `etag-${this.ctagSeq++}`;
    this.objects.set(href, { href, etag: nextEtag, rawIcs });
    this.bumpCalendarMeta();
    return nextEtag;
  }

  remoteModify(href: string, rawIcs: string): string {
    const nextEtag = `remote-etag-${++this.ctagSeq}`;
    this.objects.set(href, { href, etag: nextEtag, rawIcs });
    const nextToken = `token-${++this.syncTokenSeq}`;
    this.syncChangesLog.push({
      token: nextToken,
      changed: [{ href, etag: nextEtag }],
      deletedHrefs: [],
    });
    this.bumpCalendarMeta(nextToken);
    return nextEtag;
  }

  remoteDelete(href: string): void {
    this.objects.delete(href);
    const nextToken = `token-${++this.syncTokenSeq}`;
    this.syncChangesLog.push({
      token: nextToken,
      changed: [],
      deletedHrefs: [href],
    });
    this.bumpCalendarMeta(nextToken);
  }

  private bumpCalendarMeta(nextToken?: string): void {
    const cal = this.calendars[0];
    if (cal) {
      cal.ctag = `ctag-${++this.ctagSeq}`;
      if (nextToken) cal.syncToken = nextToken;
    }
  }

  async discover(): Promise<CaldavDiscoveryResult> {
    return {
      principalUrl: '/testuser/',
      calendarHomeUrl: '/testuser/',
    };
  }

  async listCalendars(): Promise<RemoteCalendar[]> {
    return this.calendars.map((c) => ({ ...c }));
  }

  async createCalendar(href: string, displayName: string): Promise<void> {
    if (this.calendars.some(c => c.href === href)) throw new CaldavError('Already exists', 412);
    this.calendars.push({
      href, displayName, description: null, color: '#3b82f6', timezone: 'UTC',
      supportsVevent: true, supportsVtodo: true, readOnly: false, ctag: null, syncToken: null,
    });
  }

  async renameCalendar(href: string, displayName: string): Promise<void> {
    const calendar = this.calendars.find(c => c.href === href);
    if (!calendar) throw new CaldavError('Missing calendar', 404);
    if (calendar.readOnly) throw new CaldavError('No write access', 403);
    calendar.displayName = displayName;
  }

  async getCollectionSyncMeta(calendarHref: string) {
    const cal = this.calendars.find((c) => c.href === calendarHref);
    return {
      ctag: cal?.ctag ?? null,
      syncToken: cal?.syncToken ?? null,
    };
  }

  async listObjectEtags(calendarHref: string): Promise<RemoteObjectRef[]> {
    this.listEtagsCalls += 1;
    return Array.from(this.objects.values())
      .filter((o) => o.href.startsWith(calendarHref))
      .map((o) => ({ href: o.href, etag: o.etag }));
  }

  async syncCollection(_calendarHref: string, syncToken: string): Promise<SyncCollectionResult> {
    this.syncCollectionCalls += 1;
    if (this.failNextSyncCollection) {
      this.failNextSyncCollection = false;
      throw new CaldavError('Sync token expired', 403);
    }
    const latestToken = this.calendars[0]?.syncToken ?? syncToken;
    if (syncToken === latestToken) {
      return { syncToken: latestToken, changed: [], deletedHrefs: [] };
    }
    const changed: RemoteObjectRef[] = [];
    const deletedHrefs: string[] = [];
    for (const entry of this.syncChangesLog) {
      changed.push(...entry.changed);
      deletedHrefs.push(...entry.deletedHrefs);
    }
    this.syncChangesLog = [];
    return { syncToken: latestToken, changed, deletedHrefs };
  }

  async multigetObjects(_calendarHref: string, hrefs: string[]): Promise<RemoteObjectData[]> {
    this.multigetCalls += 1;
    const results: RemoteObjectData[] = [];
    for (const href of hrefs) {
      const item = this.objects.get(href);
      if (item) results.push({ ...item });
    }
    return results;
  }

  async getObject(href: string): Promise<RemoteObjectData> {
    const item = this.objects.get(href);
    if (!item) throw new CaldavError('Not found', 404);
    return { ...item };
  }

  async putObject(
    href: string,
    icsBody: string,
    options?: { ifMatch?: string | null; ifNoneMatch?: boolean },
  ): Promise<PutObjectResult> {
    const existing = this.objects.get(href);
    if (options?.ifNoneMatch && existing) {
      throw new CaldavPreconditionError(href, null, 'Object already exists');
    }
    if (options?.ifMatch && existing && existing.etag !== options.ifMatch) {
      throw new CaldavPreconditionError(
        href,
        options.ifMatch,
        `ETag mismatch: expected ${options.ifMatch}, current ${existing.etag}`,
      );
    }
    const nextEtag = `etag-${++this.ctagSeq}`;
    this.objects.set(href, { href, etag: nextEtag, rawIcs: icsBody });
    this.bumpCalendarMeta(`token-${++this.syncTokenSeq}`);
    return { href, etag: nextEtag };
  }

  async deleteObject(href: string, options?: { ifMatch?: string | null }): Promise<void> {
    const existing = this.objects.get(href);
    if (options?.ifMatch && existing && existing.etag !== options.ifMatch) {
      throw new CaldavPreconditionError(href, options.ifMatch, 'ETag mismatch on DELETE');
    }
    this.objects.delete(href);
    this.bumpCalendarMeta(`token-${++this.syncTokenSeq}`);
  }
}

const handles: DatabaseHandle[] = [];

afterEach(() => {
  while (handles.length > 0) {
    handles.pop()?.close();
  }
});

function setupTestApp(mockServer: InMemoryCaldavServer) {
  const handle = createDatabase(':memory:');
  handles.push(handle);
  const app = createApp({
    db: handle.db,
    env: TEST_ENV,
    clientFactory: () => mockServer,
  });
  return { app, db: handle.db };
}

async function connectAndGetCookie(app: ReturnType<typeof createApp>, username = 'testuser') {
  const res = await app.request('/api/auth/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      serverUrl: 'http://radicale.local:5232',
      username,
      password: 'testpassword',
      timezone: 'Europe/Warsaw',
    }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  expect(setCookie).toContain('calvora_session=');
  expect(setCookie).toContain('HttpOnly');
  const cookiePair = setCookie.split(';')[0]!;
  const body = (await res.json()) as {
    account: { id: string };
    calendars: Array<{ id: string; href: string; displayName: string }>;
  };
  return { cookie: cookiePair, body };
}

const SAMPLE_EVENT_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Radicale//Test//EN',
  'BEGIN:VEVENT',
  'UID:seed-ev-1',
  'DTSTAMP:20260501T080000Z',
  'SUMMARY:Initial Synced Meeting',
  'DTSTART:20260615T100000Z',
  'DTEND:20260615T110000Z',
  'X-EXTERNAL-TAG:from-apple-calendar',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('CalDAV Sync Engine, ETag 412 Conflict Handling & REST API', () => {
  it('rejects unauthenticated, malformed and cross-account calendar writes before contacting DAV', async () => {
    const mock = new InMemoryCaldavServer();
    const { app } = setupTestApp(mock);
    const first = await connectAndGetCookie(app);
    const other = await connectAndGetCookie(app, 'another-user');
    const create = vi.spyOn(mock, 'createCalendar');
    const rename = vi.spyOn(mock, 'renameCalendar');
    const write = (cookie: string, body: object, id?: string) => app.request(`/api/calendars${id ? `/${id}` : ''}`, {
      method: id ? 'PATCH' : 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const id = first.body.calendars[0]!.id;
    for (const target of [undefined, id]) {
      expect((await write('', { displayName: 'Private' }, target)).status).toBe(401);
      for (const displayName of ['', '   ', null, 'x'.repeat(121), 'line\nbreak', 'a\u0000b', '\ud800']) {
        expect((await write(first.cookie, { displayName }, target)).status).toBe(400);
      }
      for (const extra of [{ href: '/other/' }, { accountId: other.body.account.id }, { readOnly: false }]) {
        expect((await write(first.cookie, { displayName: 'Work', ...extra }, target)).status).toBe(400);
      }
    }
    expect((await write(other.cookie, { displayName: 'Private' }, id)).status).toBe(404);
    expect((await write(other.cookie, { visible: false }, id)).status).toBe(404);
    expect(create).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });

  it('allows local preferences on read-only calendars without sending DAV writes', async () => {
    const mock = new InMemoryCaldavServer();
    mock.calendars[0]!.readOnly = true;
    const { app } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const rename = vi.spyOn(mock, 'renameCalendar');
    const patch = (data: object) => app.request(`/api/calendars/${body.calendars[0]!.id}`, {
      method: 'PATCH', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    expect((await patch({ displayName: 'Not allowed' })).status).toBe(403);
    const result = await patch({ visible: false, color: '#10b981' });
    expect(await result.json()).toMatchObject({ calendar: { displayName: 'Work', visible: false, color: '#10b981' } });
    expect(rename).not.toHaveBeenCalled();
  });

  it('does not cache failed creates or commit partial settings after a remote refusal', async () => {
    const mock = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const before = listAccountCalendars(db, body.account.id);
    const headers = { cookie, 'Content-Type': 'application/json' };
    vi.spyOn(mock, 'createCalendar').mockRejectedValueOnce(new CaldavError('Unavailable', 503));
    expect((await app.request('/api/calendars', {
      method: 'POST', headers, body: JSON.stringify({ displayName: 'New' }),
    })).status).toBe(502);
    mock.calendars[0]!.readOnly = true;
    const refused = await app.request(`/api/calendars/${before[0]!.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ displayName: 'Renamed', visible: false, color: '#ffffff' }),
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: 'CALENDAR_WRITE_DENIED' } });
    expect(listAccountCalendars(db, body.account.id)).toEqual(before);
  });

  it('serializes calendar writes between two distinct incremental discoveries', async () => {
    const mock = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(mock);
    const { body } = await connectAndGetCookie(app);
    const account = db.select().from(accounts).get()!;
    const options = { appSecret: TEST_ENV.APP_SECRET, clientFactory: () => mock };
    const lists = vi.spyOn(mock, 'listCalendars');
    const create = vi.spyOn(mock, 'createCalendar');
    const rename = vi.spyOn(mock, 'renameCalendar');
    const first = syncAccount(db, account.id, options);
    const created = createCalendar(db, account, { displayName: 'New' }, options);
    const renamed = updateCalendarSettings(db, account, body.calendars[0]!.id, { displayName: 'New name' }, options);
    const second = syncAccount(db, account.id, options);
    expect(create).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    const [before, added, changed, after] = await Promise.all([first, created, renamed, second]);
    expect(before.syncedCalendars).toBe(1);
    expect(after.syncedCalendars).toBe(2);
    expect(lists).toHaveBeenCalledTimes(2);
    expect(listAccountCalendars(db, account.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: added.id, displayName: 'New' }),
      expect.objectContaining({ id: changed.id, displayName: 'New name' }),
    ]));
  });

  it('only recovers interrupted syncs and retains the last success across a restart', async () => {
    const mock = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const before = db.select().from(accounts).get()!;
    expect(before.lastSyncStatus).toBe('ok');
    expect(recoverInterruptedSyncs(db)).toBe(0);
    db.update(accounts).set({ lastSyncStatus: 'syncing' }).where(eq(accounts.id, body.account.id)).run();
    expect(recoverInterruptedSyncs(db)).toBe(1);
    expect(recoverInterruptedSyncs(db)).toBe(0);
    const session = await app.request('/api/auth/session', { headers: { Cookie: cookie } });
    expect(await session.json()).toMatchObject({ account: {
      lastSyncStatus: 'error', lastSyncAt: before.lastSyncAt, lastSyncError: expect.stringContaining('restart'),
    } });
    const retry = await app.request('/api/sync', { method: 'POST', headers: { Cookie: cookie } });
    expect(retry.status).toBe(200);
    expect(db.select().from(accounts).get()).toMatchObject({ lastSyncStatus: 'ok', lastSyncError: null });
  });

  it('shares simultaneous incremental refreshes of one account and releases the slot afterwards', async () => {
    const mock = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(mock);
    const { body } = await connectAndGetCookie(app);
    const lists = vi.spyOn(mock, 'listCalendars');
    const refresh = () => syncAccount(db, body.account.id, {
      appSecret: TEST_ENV.APP_SECRET, clientFactory: () => mock, forceFull: false,
    });
    const [first, second] = await Promise.all([refresh(), refresh()]);
    expect(lists).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    await refresh();
    expect(lists).toHaveBeenCalledTimes(2);
  });

  it('queues a distinct full sync after a failing refresh without sharing its error', async () => {
    const mock = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(mock);
    const { body } = await connectAndGetCookie(app);
    const lists = vi.spyOn(mock, 'listCalendars').mockRejectedValueOnce(new Error('interrupted'));
    const options = { appSecret: TEST_ENV.APP_SECRET, clientFactory: () => mock };
    const first = syncAccount(db, body.account.id, options);
    const second = syncAccount(db, body.account.id, { ...options, forceFull: true });
    const started = lists.mock.calls.length;
    await expect(first).rejects.toThrow('interrupted');
    await expect(second).resolves.toMatchObject({ syncedCalendars: 1 });
    expect(started).toBe(1);
    expect(lists).toHaveBeenCalledTimes(2);
    expect(db.select().from(accounts).get()?.lastSyncStatus).toBe('ok');
  });

  it('connects with auto-discovery, encrypts credentials at rest, and runs incremental sync', async () => {
    const mock = new InMemoryCaldavServer();
    mock.seedObject('/testuser/work/seed-ev-1.ics', SAMPLE_EVENT_ICS, 'etag-seed-1');
    const { app, db } = setupTestApp(mock);

    const { cookie, body } = await connectAndGetCookie(app);
    expect(body.calendars).toHaveLength(1);
    const calendarId = body.calendars[0]!.id;

    // Password must never be stored in plaintext
    const acctRow = db.select().from(accounts).where(eq(accounts.id, body.account.id)).get();
    expect(acctRow?.encryptedPassword).not.toBe('testpassword');
    expect(acctRow?.passwordIv).toBeTruthy();
    expect(acctRow?.passwordTag).toBeTruthy();

    // connectAccount already ran initial forceFull sync; verify seeded object was fetched via multiget
    expect(mock.multigetCalls).toBe(1);

    // Subsequent sync with no remote changes should be an incremental no-op
    const sync1 = await app.request('/api/sync', {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(sync1.status).toBe(200);
    const sync1Json = (await sync1.json()) as { updatedObjects: number; deletedObjects: number };
    expect(sync1Json.updatedObjects).toBe(0);
    expect(sync1Json.deletedObjects).toBe(0);

    // Verify event is queryable from SQLite cache
    const eventsRes = await app.request(
      '/api/events?start=2026-06-14T00:00:00Z&end=2026-06-17T00:00:00Z&tz=UTC',
      { headers: { Cookie: cookie } },
    );
    expect(eventsRes.status).toBe(200);
    const eventsJson = (await eventsRes.json()) as { occurrences: Array<{ summary: string }> };
    expect(eventsJson.occurrences).toHaveLength(1);
    expect(eventsJson.occurrences[0]?.summary).toBe('Initial Synced Meeting');

    // Remote update -> incremental sync-collection picks up only changed item
    const updatedRemoteIcs = SAMPLE_EVENT_ICS.replace(
      'SUMMARY:Initial Synced Meeting',
      'SUMMARY:Updated Remotely',
    );
    mock.remoteModify('/testuser/work/seed-ev-1.ics', updatedRemoteIcs);

    const sync2 = await app.request('/api/sync', {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(sync2.status).toBe(200);
    const sync2Json = (await sync2.json()) as { updatedObjects: number; deletedObjects: number };
    expect(sync2Json.updatedObjects).toBe(1);
    expect(mock.syncCollectionCalls).toBeGreaterThanOrEqual(1);

    // Remote deletion -> incremental sync removes cached object
    mock.remoteDelete('/testuser/work/seed-ev-1.ics');
    const sync3 = await app.request('/api/sync', {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(sync3.status).toBe(200);
    const sync3Json = (await sync3.json()) as { deletedObjects: number };
    expect(sync3Json.deletedObjects).toBe(1);

    const afterDel = await app.request(
      `/api/events?start=2026-06-14T00:00:00Z&end=2026-06-17T00:00:00Z&calendarIds=${calendarId}`,
      { headers: { Cookie: cookie } },
    );
    const afterDelJson = (await afterDel.json()) as { occurrences: unknown[] };
    expect(afterDelJson.occurrences).toHaveLength(0);
  });

  it('falls back to ETag diff sync when sync-collection token expires', async () => {
    const mock = new InMemoryCaldavServer();
    mock.seedObject('/testuser/work/seed-ev-1.ics', SAMPLE_EVENT_ICS, 'etag-seed-1');
    const { app } = setupTestApp(mock);
    const { cookie } = await connectAndGetCookie(app);

    // Initial sync
    await app.request('/api/sync', { method: 'POST', headers: { Cookie: cookie } });
    const etagCallsBefore = mock.listEtagsCalls;

    // Simulate expired sync-token on next sync after a remote change
    const updatedIcs = SAMPLE_EVENT_ICS.replace(
      'SUMMARY:Initial Synced Meeting',
      'SUMMARY:Recovered Via Fallback',
    );
    mock.remoteModify('/testuser/work/seed-ev-1.ics', updatedIcs);
    mock.failNextSyncCollection = true;

    const syncRes = await app.request('/api/sync', {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(syncRes.status).toBe(200);
    expect(mock.listEtagsCalls).toBeGreaterThan(etagCallsBefore);

    const eventsRes = await app.request(
      '/api/events?start=2026-06-14T00:00:00Z&end=2026-06-17T00:00:00Z&tz=UTC',
      { headers: { Cookie: cookie } },
    );
    const eventsJson = (await eventsRes.json()) as { occurrences: Array<{ summary: string }> };
    expect(eventsJson.occurrences[0]?.summary).toBe('Recovered Via Fallback');
  });

  it('handles HTTP 412 ETag precondition failure without data loss and resolves both keep_local and keep_remote', async () => {
    const mock = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const calendarId = body.calendars[0]!.id;

    // 1. Create event locally via REST API
    const createRes = await app.request('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        calendarId,
        summary: 'Sprint Planning',
        start: '2026-07-01T09:00:00Z',
        end: '2026-07-01T10:00:00Z',
        isAllDay: false,
        timezone: 'UTC',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      event: { objectId: string; uid: string; etag: string };
    };
    const { objectId, uid, etag: initialEtag } = created.event;
    const href = `/testuser/work/${uid}.ics`;

    // 2. Simulate concurrent remote edit by another client (changes ETag on server)
    const currentRemote = mock.objects.get(href)!;
    const remoteEditedIcs = currentRemote.rawIcs.replace(
      'SUMMARY:Sprint Planning',
      'SUMMARY:Sprint Planning (Edited on iPhone)',
    );
    const remoteNewEtag = mock.remoteModify(href, remoteEditedIcs);
    expect(remoteNewEtag).not.toBe(initialEtag);

    // 3. Client attempts PATCH with stale ETag -> must receive 409 ETAG_CONFLICT
    const conflictRes = await app.request(`/api/events/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        calendarId,
        etag: initialEtag,
        summary: 'Sprint Planning (Edited in Calvora)',
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictPayload = (await conflictRes.json()) as {
      error: { code: string; details: { remoteEtag: string; remoteSummary: string } };
    };
    expect(conflictPayload.error.code).toBe('ETAG_CONFLICT');
    expect(conflictPayload.error.details.remoteEtag).toBe(remoteNewEtag);
    expect(conflictPayload.error.details.remoteSummary).toBe(
      'Sprint Planning (Edited on iPhone)',
    );

    // 4. Verify conflict is persisted and surfaced via GET /api/conflicts
    const listConflictsRes = await app.request('/api/conflicts', {
      headers: { Cookie: cookie },
    });
    expect(listConflictsRes.status).toBe(200);
    const conflictsJson = (await listConflictsRes.json()) as {
      conflicts: Array<{ objectId: string; localSummary: string; remoteSummary: string }>;
    };
    expect(conflictsJson.conflicts).toHaveLength(1);
    expect(conflictsJson.conflicts[0]).toMatchObject({
      objectId,
      localSummary: 'Sprint Planning (Edited in Calvora)',
      remoteSummary: 'Sprint Planning (Edited on iPhone)',
    });

    // 5. Resolve with keep_local -> pushes local edits using latest remote ETag
    const resolveLocal = await app.request(`/api/conflicts/${objectId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ resolution: 'keep_local' }),
    });
    expect(resolveLocal.status).toBe(200);
    expect(mock.objects.get(href)?.rawIcs).toContain('Sprint Planning (Edited in Calvora)');

    const cachedAfterLocal = db
      .select()
      .from(calendarObjects)
      .where(eq(calendarObjects.id, objectId))
      .get();
    expect(cachedAfterLocal?.syncStatus).toBe('synced');

    // 6. Trigger a second conflict and resolve with keep_remote
    const staleEtag2 = cachedAfterLocal!.etag!;
    const remoteAgainIcs = mock.objects
      .get(href)!
      .rawIcs.replace('Sprint Planning (Edited in Calvora)', 'Remote Wins Summary');
    mock.remoteModify(href, remoteAgainIcs);

    const conflictRes2 = await app.request(`/api/events/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        calendarId,
        etag: staleEtag2,
        summary: 'Local Loses Summary',
      }),
    });
    expect(conflictRes2.status).toBe(409);

    const resolveRemote = await app.request(`/api/conflicts/${objectId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ resolution: 'keep_remote' }),
    });
    expect(resolveRemote.status).toBe(200);

    const cachedAfterRemote = db
      .select()
      .from(calendarObjects)
      .where(eq(calendarObjects.id, objectId))
      .get();
    expect(cachedAfterRemote?.syncStatus).toBe('synced');
    expect(cachedAfterRemote?.rawIcs).toContain('Remote Wins Summary');
  });

  it('creates VTODO tasks and supports time-blocking onto the calendar grid', async () => {
    const mock = new InMemoryCaldavServer();
    const { app } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const calendarId = body.calendars[0]!.id;

    const createTodoRes = await app.request('/api/todos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        calendarId,
        summary: 'Write CalDAV sync tests',
        priority: 2,
        estimatedMinutes: 90,
      }),
    });
    expect(createTodoRes.status).toBe(201);
    const { todo } = (await createTodoRes.json()) as { todo: { uid: string; summary: string } };
    expect(todo.summary).toBe('Write CalDAV sync tests');

    const wrongSource = await app.request(`/api/todos/${encodeURIComponent(todo.uid)}/time-block`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        sourceCalendarId: 'other-calendar',
        targetCalendarId: calendarId,
        start: '2026-07-02T13:00:00Z',
        end: '2026-07-02T14:30:00Z',
      }),
    });
    expect(wrongSource.status).toBe(404);

    const tbRes = await app.request(`/api/todos/${encodeURIComponent(todo.uid)}/time-block`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        sourceCalendarId: calendarId,
        targetCalendarId: calendarId,
        start: '2026-07-02T13:00:00Z',
        end: '2026-07-02T14:30:00Z',
        timezone: 'UTC',
      }),
    });
    expect(tbRes.status).toBe(201);
    const tbJson = (await tbRes.json()) as {
      occurrence: { summary: string; linkedTodoUid: string | null };
      todo: { uid: string };
    };
    expect(tbJson.occurrence.summary).toBe('Write CalDAV sync tests');
    expect(tbJson.occurrence.linkedTodoUid).toBe(todo.uid);
    expect(tbJson.todo.uid).toBe(todo.uid);
  });
});
