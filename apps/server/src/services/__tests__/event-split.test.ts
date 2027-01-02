import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../app.js';
import type { EnvConfig } from '../../config/env.js';
import { createDatabase, type DatabaseHandle } from '../../db/client.js';
import { accounts, calendarObjects, calendars } from '../../db/schema.js';
import {
  CaldavAuthError, CaldavError, CaldavNetworkError, CaldavNotFoundError, CaldavPreconditionError,
} from '../../caldav/errors.js';
import type { RemoteCalendar } from '../../caldav/types.js';
import { syncAccount, type ICaldavClient } from '../sync.service.js';
import { deleteEvent, updateEvent } from '../event.service.js';

const ENV: EnvConfig = {
  NODE_ENV: 'test', PORT: 3001, HOST: '127.0.0.1', DB_PATH: ':memory:',
  APP_SECRET: 'test-app-secret-for-calvora-unit-tests-1234567890',
  CORS_ORIGIN: 'http://localhost:5173', SESSION_TTL_DAYS: 7, COOKIE_SECURE: false,
};

const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Other//App//EN',
  'BEGIN:VEVENT', 'UID:series-1', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Series',
  'DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', 'RRULE:FREQ=DAILY;COUNT=5',
  'X-CUSTOM:kept', 'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n');
const SOURCE = '/u/work/original-name.ics';
const THIRD = '2027-01-06T09:00:00.000Z';

const collection = (href: string, patch: Partial<RemoteCalendar> = {}): RemoteCalendar => ({
  href, displayName: href, description: null, color: '#3b82f6', timezone: 'UTC',
  supportsVevent: true, supportsVtodo: true, readOnly: false, ctag: null, syncToken: null, ...patch,
});

class FakeServer implements ICaldavClient {
  objects = new Map<string, { etag: string; rawIcs: string }>();
  log: string[] = [];
  seq = 0;

  seed(href: string, rawIcs = ICS) {
    this.objects.set(href, { etag: `e${++this.seq}`, rawIcs });
  }
  async discover() { return { principalUrl: '/u/', calendarHomeUrl: '/u/' }; }
  async listCalendars() { return [collection('/u/work/')]; }
  async createCalendar() {}
  async renameCalendar() {}
  async getCollectionSyncMeta() { return { ctag: null, syncToken: null }; }
  async listObjectEtags(calendar: string) {
    return [...this.objects].filter(([href]) => href.startsWith(calendar)).map(([href, o]) => ({ href, etag: o.etag }));
  }
  async syncCollection(): Promise<never> { throw new CaldavError('unsupported'); }
  async multigetObjects(_calendar: string, hrefs: string[]) {
    return hrefs.flatMap(href => this.objects.has(href) ? [{ href, ...this.objects.get(href)! }] : []);
  }
  async getObject(href: string) {
    const object = this.objects.get(href);
    if (!object) throw new CaldavNotFoundError(href);
    return { href, ...object };
  }
  async putObject(href: string, rawIcs: string, options: { ifMatch?: string | null; ifNoneMatch?: boolean } = {}) {
    this.log.push(`PUT ${href === SOURCE ? 'original' : 'tail'} ${options.ifNoneMatch ? 'If-None-Match' : options.ifMatch}`);
    const current = this.objects.get(href);
    if (options.ifNoneMatch ? current : current?.etag !== options.ifMatch) throw new CaldavPreconditionError(href, null);
    this.seed(href, rawIcs);
    return { href, etag: this.objects.get(href)!.etag };
  }
  async deleteObject(href: string, options: { ifMatch?: string | null } = {}) {
    this.log.push(`DELETE ${href === SOURCE ? 'original' : 'tail'} ${options.ifMatch}`);
    if (options.ifMatch !== this.objects.get(href)?.etag) throw new CaldavPreconditionError(href, options.ifMatch ?? null);
    this.objects.delete(href);
  }
}

let server: FakeServer;
let handle: DatabaseHandle;
let app: ReturnType<typeof createApp>;
let cookie: string;
let calendarId: string;
let accountId: string;

async function login(username: string) {
  const response = await app.request('/api/auth/connect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverUrl: 'http://dav.local', username, password: 'p', timezone: 'UTC' }),
  });
  expect(response.status).toBe(200);
  const body = await response.json() as { account: { id: string }; calendars: Array<{ id: string }> };
  return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, accountId: body.account.id, calendarId: body.calendars[0]!.id };
}

interface Answer { event?: { uid: string; etag: string }; scope?: string; error?: { code: string } }
async function answer(response: Response) {
  const body = await response.json() as Answer;
  return { status: response.status, code: body.error?.code, uid: body.event?.uid, scope: body.scope };
}
const edit = async (body: Record<string, unknown> = {}, as = cookie) => answer(await app.request('/api/events/series-1', {
  method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: as },
  body: JSON.stringify({ calendarId, scope: 'following', recurrenceId: THIRD, summary: 'Changed', ...body }),
}));
const remove = async (query: Record<string, string> = {}, as = cookie) => answer(await app.request(
  `/api/events/series-1?${new URLSearchParams({ calendarId, scope: 'following', recurrenceId: THIRD, ...query })}`,
  { method: 'DELETE', headers: { Cookie: as } }));

async function shown() {
  const response = await app.request(`/api/events?${new URLSearchParams({
    start: '2027-01-01T00:00:00Z', end: '2027-02-01T00:00:00Z' })}`, { headers: { Cookie: cookie } });
  return (await response.json() as { occurrences: Array<{ start: string; summary: string }> }).occurrences
    .map(o => `${o.start.slice(8, 10)} ${o.summary}`);
}
const SPLIT = ['04 Series', '05 Series', '06 Changed', '07 Changed', '08 Changed'];
const WHOLE = ['04 Series', '05 Series', '06 Series', '07 Series', '08 Series'];
const BOTH = [...WHOLE, '06 Changed', '07 Changed', '08 Changed'];
const tailHref = () => [...server.objects.keys()].find(href => href !== SOURCE);

/** What a fresh client would see on the CalDAV server. */
async function synced() {
  const account = handle.db.select().from(accounts).where(eq(accounts.id, accountId)).get()!;
  await syncAccount(handle.db, account.id, { appSecret: ENV.APP_SECRET, client: server, forceFull: true });
  return shown();
}

beforeEach(async () => {
  server = new FakeServer();
  server.seed(SOURCE);
  handle = createDatabase(':memory:');
  app = createApp({ db: handle.db, env: ENV, clientFactory: () => server });
  ({ cookie, calendarId, accountId } = await login('first'));
  server.log = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  handle.close();
});

describe('changing this and following occurrences', () => {
  it('creates the new series first, then shortens the original conditionally', async () => {
    const result = await edit({ etag: 'e1' });
    expect(result.status).toBe(200);
    expect(result.uid).not.toBe('series-1');
    expect(server.log).toEqual(['PUT tail If-None-Match', 'PUT original e1']);
    expect(tailHref()).toBe(`/u/work/${result.uid}.ics`);
    expect(server.objects.get(SOURCE)!.rawIcs).toContain('RRULE:FREQ=DAILY;COUNT=2');
    expect(server.objects.get(tailHref()!)!.rawIcs).toContain('X-CUSTOM:kept');
    expect(await shown()).toEqual(SPLIT);
    expect(await synced()).toEqual(SPLIT);
  });

  it('edits the entire series when the first occurrence is selected', async () => {
    expect(await edit({ recurrenceId: '2027-01-04T09:00:00.000Z' })).toMatchObject({ status: 200, uid: 'series-1' });
    expect(server.log).toEqual(['PUT original e1']);
    expect(await shown()).toEqual(WHOLE.map(text => text.replace('Series', 'Changed')));
  });

  it('keeps one resource when every earlier occurrence was deleted', async () => {
    server.seed(SOURCE, ICS.replace('X-CUSTOM:kept', 'EXDATE:20270104T090000Z,20270105T090000Z'));
    await synced();
    server.log = [];
    expect(await edit()).toMatchObject({ status: 200, uid: 'series-1' });
    expect(server.log).toEqual(['PUT original e2']);
    expect(await shown()).toEqual(SPLIT.slice(2));
  });

  it('isolates accounts', async () => {
    const other = await login('second');
    server.log = [];
    for (const call of [edit, remove]) {
      expect((await call({}, other.cookie)).status).toBe(404);
      expect((await call({}, '')).status).toBe(401);
    }
    // The same resource seen by another account keeps its own cached copy.
    expect((await edit()).status).toBe(200);
    const rows = handle.db.select().from(calendarObjects).where(eq(calendarObjects.calendarId, other.calendarId)).all();
    expect(rows.map(row => row.rawIcs)).toEqual([ICS]);
  });

  it('refuses meetings, conflicts, read-only calendars, other versions and impossible splits without writing', async () => {
    const set = (values: Partial<typeof calendarObjects.$inferInsert>) => handle.db.update(calendarObjects).set(values).run();
    for (const call of [edit, remove]) {
      expect(await call({ etag: 'older' })).toMatchObject({ status: 409, code: 'SPLIT_CHANGED' });
      expect(await call({ recurrenceId: '2027-01-06T10:00:00.000Z' })).toMatchObject({ status: 404, code: 'SPLIT_NOT_FOUND' });
      expect((await call({ recurrenceId: '' })).status).toBe(400);
      set({ rawIcs: ICS.replace('X-CUSTOM:kept', 'ORGANIZER:mailto:a@example.org\r\nATTENDEE:mailto:b@example.org') });
      expect(await call()).toMatchObject({ status: 400, code: 'SPLIT_MEETING' });
      set({ rawIcs: ICS.replace('X-CUSTOM:kept', 'EXRULE:FREQ=WEEKLY') });
      expect(await call()).toMatchObject({ status: 400, code: 'SPLIT_UNSUPPORTED' });
      set({ rawIcs: ICS, syncStatus: 'conflict' });
      expect(await call()).toMatchObject({ status: 409, code: 'SPLIT_NOT_SYNCED' });
      set({ syncStatus: 'synced' });
      handle.db.update(calendars).set({ readOnly: true }).run();
      expect((await call()).status).toBe(400);
      handle.db.update(calendars).set({ readOnly: false }).run();
    }
    expect(server.log).toEqual([]);
  });

  it.each([true, false])('stops before writing when the series changed upstream (still present: %s)', async (present) => {
    if (present) server.seed(SOURCE, ICS.replace('SUMMARY:Series', 'SUMMARY:Remote'));
    else server.objects.delete(SOURCE);
    expect(await edit()).toMatchObject({ status: 409, code: 'SPLIT_CHANGED' });
    expect(server.log).toEqual([]);
  });

  it('previews the tail', async () => {
    const response = await app.request(`/api/events/recurrence-preview?${new URLSearchParams({
      calendarId, uid: 'series-1', recurrenceId: THIRD, rrule: 'FREQ=WEEKLY;COUNT=2' })}`, { headers: { Cookie: cookie } });
    expect(await response.json()).toEqual({ isAllDay: false, hasMore: false,
      startsUtcMs: [Date.UTC(2027, 0, 6, 9), Date.UTC(2027, 0, 13, 9)] });
  });
});

describe('a failed split', () => {
  /** Replace PUT for one of the two resources. */
  const onPut = (target: 'original' | 'tail', run: (put: () => Promise<{ href: string; etag: string }>) => Promise<{ href: string; etag: string }>) => {
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementation((href, ics, options) =>
      (href === SOURCE) === (target === 'original') ? run(() => put(href, ics, options)) : put(href, ics, options));
  };
  const original = () => server.objects.get(SOURCE)?.rawIcs;

  it('leaves the series alone when the new one is refused', async () => {
    onPut('tail', async () => { throw new CaldavAuthError(); });
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_REFUSED' });
    expect([...server.objects.keys()]).toEqual([SOURCE]);
    expect(original()).toBe(ICS);
    expect(await shown()).toEqual(WHOLE);
  });

  it.each([true, false])('never shortens the original after an interrupted first write (stored: %s)', async (stored) => {
    onPut('tail', async (put) => {
      if (stored) await put();
      throw new CaldavNetworkError('timeout');
    });
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_UNCONFIRMED' });
    expect(original()).toBe(ICS);
    expect(server.objects.size).toBe(stored ? 2 : 1);
    expect(server.log.filter(line => !line.startsWith('PUT tail'))).toEqual([]);
    expect((await shown()).sort()).toEqual([...(stored ? BOTH : WHOLE)].sort());
  });

  it('withdraws a new series that the server did not store completely', async () => {
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementation((href, ics, options) => put(href, ics.replace(/COUNT=3/, 'COUNT=1'), options));
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_REFUSED' });
    expect([...server.objects]).toEqual([[SOURCE, { etag: 'e1', rawIcs: ICS }]]);
  });

  it.each([new CaldavAuthError(), new CaldavPreconditionError(SOURCE, 'e1')])(
    'withdraws the new series when shortening is refused and the original is unchanged', async (error) => {
      onPut('original', async () => { throw error; });
      expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_REFUSED' });
      expect(server.log).toEqual(['PUT tail If-None-Match', 'DELETE tail e2']);
      expect([...server.objects]).toEqual([[SOURCE, { etag: 'e1', rawIcs: ICS }]]);
      expect(await shown()).toEqual(WHOLE);
    });

  it('keeps and shows both when the original changed in the meantime', async () => {
    onPut('original', async (put) => {
      server.seed(SOURCE, ICS.replace('SUMMARY:Series', 'SUMMARY:Remote'));
      return put();
    });
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_PARTIAL' });
    expect(original()).toContain('SUMMARY:Remote');
    const both = BOTH.map(text => text.replace('Series', 'Remote')).sort();
    expect((await shown()).sort()).toEqual(both);
    expect((await synced()).sort()).toEqual(both);
  });

  it('keeps the new series when the original disappeared', async () => {
    onPut('original', async (put) => {
      server.objects.delete(SOURCE);
      return put();
    });
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_PARTIAL' });
    expect(await synced()).toEqual(SPLIT.slice(2));
  });

  it('keeps and shows both when shortening is uncertain', async () => {
    onPut('original', async () => { throw new CaldavNetworkError('timeout'); });
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_PARTIAL' });
    expect(server.objects.size).toBe(2);
    expect((await shown()).sort()).toEqual([...BOTH].sort());
  });

  it('keeps both when the original cannot be checked', async () => {
    const get = server.getObject.bind(server);
    let refused = false;
    onPut('original', async () => { refused = true; throw new CaldavAuthError(); });
    vi.spyOn(server, 'getObject').mockImplementation(async (href) => {
      if (refused) throw new CaldavNetworkError('down');
      return get(href);
    });
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_PARTIAL' });
    expect(server.objects.size).toBe(2);
    expect((await shown()).sort()).toEqual([...BOTH].sort());
  });

  it('keeps both when the new series cannot be withdrawn', async () => {
    onPut('original', async () => { throw new CaldavAuthError(); });
    vi.spyOn(server, 'deleteObject').mockRejectedValue(new CaldavNetworkError('down'));
    expect(await edit()).toMatchObject({ status: 502, code: 'SPLIT_PARTIAL' });
    expect((await shown()).sort()).toEqual([...BOTH].sort());
  });

  it('completes when the original was shortened but the response was lost', async () => {
    onPut('original', async (put) => {
      await put();
      throw new CaldavNetworkError('timeout');
    });
    expect((await edit()).status).toBe(200);
    expect(await shown()).toEqual(SPLIT);
    expect(await synced()).toEqual(SPLIT);
  });
});

describe('deleting this and following occurrences', () => {
  it('only shortens the original', async () => {
    expect(await remove({ etag: 'e1' })).toMatchObject({ status: 200, scope: 'following' });
    expect(server.log).toEqual(['PUT original e1']);
    expect(await shown()).toEqual(WHOLE.slice(0, 2));
    expect(await synced()).toEqual(WHOLE.slice(0, 2));
  });

  it('deletes the entire series from its first occurrence, or when nothing visible would remain', async () => {
    expect(await remove({ recurrenceId: '2027-01-04T09:00:00.000Z' })).toMatchObject({ status: 200, scope: 'all' });
    expect(server.log).toEqual(['DELETE original e1']);
    server.seed(SOURCE, ICS.replace('X-CUSTOM:kept', 'EXDATE:20270104T090000Z,20270105T090000Z'));
    await synced();
    expect(await remove()).toMatchObject({ status: 200, scope: 'all' });
    expect(server.objects.size).toBe(0);
  });

  it('reports a conflict without changing the remote version', async () => {
    server.seed(SOURCE, ICS.replace('SUMMARY:Series', 'SUMMARY:Remote'));
    expect(await remove()).toMatchObject({ status: 409, code: 'ETAG_CONFLICT' });
    expect(server.objects.get(SOURCE)!.rawIcs).toContain('SUMMARY:Remote');
    expect(handle.db.select().from(calendarObjects).get()).toMatchObject({ syncStatus: 'conflict', rawIcs: ICS, conflictRemoteEtag: 'e2' });
  });

  it('keeps the cached series when the write fails', async () => {
    vi.spyOn(server, 'putObject').mockRejectedValue(new CaldavNetworkError('down'));
    expect((await remove()).status).toBe(502);
    expect(await shown()).toEqual(WHOLE);
  });

  it('runs between syncs, like an edit', async () => {
    const account = handle.db.select().from(accounts).where(eq(accounts.id, accountId)).get()!;
    const options = { appSecret: ENV.APP_SECRET, client: server };
    const order: string[] = [];
    const list = server.listCalendars.bind(server);
    vi.spyOn(server, 'listCalendars').mockImplementation(async () => {
      order.push('sync starts');
      await new Promise(resolve => setTimeout(resolve, 10));
      return list();
    });
    const query = { calendarId, scope: 'following' as const };
    await Promise.all([
      syncAccount(handle.db, accountId, options).then(() => order.push('sync ends')),
      updateEvent(handle.db, account, 'series-1', { ...query, recurrenceId: THIRD, summary: 'Changed' }, 'UTC', options)
        .then(() => order.push('split')),
      deleteEvent(handle.db, account, 'series-1', { ...query, recurrenceId: '2027-01-05T09:00:00.000Z' }, options)
        .then(() => order.push('deleted')),
    ]);
    expect(order).toEqual(['sync starts', 'sync ends', 'split', 'deleted']);
    expect(await shown()).toEqual(['04 Series', ...SPLIT.slice(2)]);
  });
});
