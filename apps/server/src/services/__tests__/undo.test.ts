import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { createDatabase, type DatabaseHandle } from '../../db/client.js';
import { calendarObjects, calendars } from '../../db/schema.js';
import { CaldavError, CaldavNetworkError, CaldavNotFoundError, CaldavPreconditionError } from '../../caldav/errors.js';
import type { PutObjectResult } from '../../caldav/types.js';
import { syncAccount, type ICaldavClient } from '../sync.service.js';
import { MAX_UNDO_PER_ACCOUNT, UNDO_TTL_MS } from '../undo.service.js';

const resource = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Other//App//EN', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const SERIES = resource('BEGIN:VEVENT', 'UID:series', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Series',
  'DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=4', 'X-CUSTOM;X-P=1:kept', 'END:VEVENT');
const TASK = resource('BEGIN:VTODO', 'UID:task', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Task', 'X-CUSTOM:kept', 'END:VTODO');
const EVENT_HREF = '/u/work/other-name.ics';
const TASK_HREF = '/u/work/task.ics';

class FakeServer implements ICaldavClient {
  objects = new Map<string, { etag: string; rawIcs: string }>();
  log: string[] = [];
  seq = 0;

  seed(href: string, rawIcs: string) {
    this.objects.set(href, { etag: `e${++this.seq}`, rawIcs });
  }
  async discover() { return { principalUrl: '/u/', calendarHomeUrl: '/u/' }; }
  async listCalendars() {
    return [{ href: '/u/work/', displayName: 'Work', description: null, color: '#3b82f6', timezone: 'UTC',
      supportsVevent: true, supportsVtodo: true, readOnly: false, ctag: null, syncToken: null }];
  }
  async createCalendar() {}
  async renameCalendar() {}
  async getCollectionSyncMeta() { return { ctag: null, syncToken: null }; }
  async listObjectEtags() { return [...this.objects].map(([href, o]) => ({ href, etag: o.etag })); }
  async syncCollection(): Promise<never> { throw new CaldavError('unsupported'); }
  async multigetObjects(_calendar: string, hrefs: string[]) {
    return hrefs.flatMap(href => this.objects.has(href) ? [{ href, ...this.objects.get(href)! }] : []);
  }
  async getObject(href: string) {
    const object = this.objects.get(href);
    if (!object) throw new CaldavNotFoundError(href);
    return { href, ...object };
  }
  async putObject(href: string, rawIcs: string,
    options: { ifMatch?: string | null; ifNoneMatch?: boolean } = {}): Promise<PutObjectResult> {
    this.log.push(`PUT ${href} ${options.ifNoneMatch ? 'If-None-Match' : `If-Match ${options.ifMatch}`}`);
    const current = this.objects.get(href)?.etag;
    if (options.ifNoneMatch ? current : options.ifMatch !== current) throw new CaldavPreconditionError(href, options.ifMatch ?? null);
    this.seed(href, rawIcs);
    return { href, etag: this.objects.get(href)!.etag };
  }
  async deleteObject(href: string, options: { ifMatch?: string | null } = {}) {
    if (options.ifMatch !== this.objects.get(href)?.etag) throw new CaldavPreconditionError(href, options.ifMatch ?? null);
    this.objects.delete(href);
  }
}

let server: FakeServer;
let handle: DatabaseHandle;
let app: ReturnType<typeof createApp>;
let user: { cookie: string; accountId: string; calendarId: string };

async function login(username: string) {
  const response = await app.request('/api/auth/connect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverUrl: 'http://dav.local', username, password: 'p', timezone: 'UTC' }),
  });
  expect(response.status).toBe(200);
  const body = await response.json() as { account: { id: string }; calendars: Array<{ id: string }> };
  return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, accountId: body.account.id, calendarId: body.calendars[0]!.id };
}

async function remove(path: string, params: Record<string, string> = {}): Promise<string | undefined> {
  const response = await app.request(`/api/${path}?${new URLSearchParams({ calendarId: user.calendarId, ...params })}`,
    { method: 'DELETE', headers: { Cookie: user.cookie } });
  expect(response.status).toBe(200);
  return (await response.json() as { undoToken?: string }).undoToken;
}
const removeOccurrence = () => remove('events/series', { scope: 'this', recurrenceId: '2027-01-11T09:00:00.000Z' });

async function undo(token: string | undefined, as = user.cookie, extra = {}) {
  const response = await app.request('/api/undo', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: as }, body: JSON.stringify({ token, ...extra }),
  });
  const json = await response.json() as { error?: { code: string }; etag?: string; objectId?: string };
  return { status: response.status, code: json.error?.code, json };
}
const cached = (href: string) => handle.db.select().from(calendarObjects).where(eq(calendarObjects.href, href)).get();

beforeEach(async () => {
  server = new FakeServer();
  server.seed(EVENT_HREF, SERIES);
  server.seed(TASK_HREF, TASK);
  handle = createDatabase(':memory:');
  app = createApp({ db: handle.db, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: 'x'.repeat(40) }), clientFactory: () => server });
  user = await login('first');
  server.log = [];
});
afterEach(() => {
  vi.useRealTimers();
  handle.close();
});

describe('undo of a deletion', () => {
  it.each([['events/series', EVENT_HREF, SERIES], ['todos/task', TASK_HREF, TASK]])(
    'recreates the exact resource of %s at its address', async (path, href, rawIcs) => {
      const token = await remove(path);
      expect(server.objects.has(href)).toBe(false);
      expect(cached(href)).toBeUndefined();
      const result = await undo(token);
      expect(result).toMatchObject({ status: 200, json: { restored: true, etag: 'e3' } });
      expect(server.log).toEqual([`PUT ${href} If-None-Match`]);
      expect(server.objects.get(href)).toEqual({ etag: 'e3', rawIcs });
      expect(cached(href)).toMatchObject({ rawIcs, etag: 'e3', syncStatus: 'synced', id: result.json.objectId });
    },
  );

  it('restores one occurrence over the version left by the delete', async () => {
    const before = cached(EVENT_HREF)!.id;
    const token = await removeOccurrence();
    expect(server.objects.get(EVENT_HREF)!.rawIcs).toContain('EXDATE');
    server.log = [];
    expect(await undo(token)).toMatchObject({ status: 200, json: { objectId: before, etag: 'e4' } });
    expect(server.log).toEqual([`PUT ${EVENT_HREF} If-Match e3`]);
    expect(server.objects.get(EVENT_HREF)!.rawIcs).toBe(SERIES);
  });

  it('reports the first result to a repeated or simultaneous request without writing again', async () => {
    const token = await remove('todos/task');
    const [a, b] = await Promise.all([undo(token), undo(token)]);
    expect(a.status).toBe(200);
    expect(b).toEqual(a);
    // Deleted again elsewhere: the used token must not bring it back.
    server.objects.delete(TASK_HREF);
    expect(await undo(token)).toEqual(a);
    expect(server.log).toHaveLength(1);
  });

  it.each(['todos/task', 'occurrence'])('recognizes its own write after a lost response (%s)', async (what) => {
    const token = what === 'occurrence' ? await removeOccurrence() : await remove(what);
    const href = what === 'occurrence' ? EVENT_HREF : TASK_HREF;
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementationOnce(async (...args) => {
      await put(...args);
      throw new CaldavNetworkError('timeout');
    });
    expect(await undo(token)).toMatchObject({ status: 502 });
    expect(await undo(token)).toMatchObject({ status: 200, json: { etag: server.objects.get(href)!.etag } });
    expect(cached(href)).toMatchObject({ etag: server.objects.get(href)!.etag, syncStatus: 'synced' });
  });

  it('can be tried again after a failure, also while checking a refused write', async () => {
    const token = await remove('todos/task');
    vi.spyOn(server, 'putObject').mockRejectedValueOnce(new CaldavNetworkError('down'));
    expect(await undo(token)).toMatchObject({ status: 502, code: 'CALDAV_UPSTREAM_ERROR' });
    vi.spyOn(server, 'putObject').mockRejectedValueOnce(new CaldavPreconditionError(TASK_HREF, null));
    vi.spyOn(server, 'getObject').mockRejectedValueOnce(new CaldavNetworkError('down'));
    expect((await undo(token)).status).toBe(502);
    expect((await undo(token)).status).toBe(200);
  });

  it.each(['recreated', 'edited', 'deleted'])('never overwrites an item %s remotely', async (change) => {
    const token = change === 'recreated' ? await remove('events/series') : await removeOccurrence();
    const other = SERIES.replace('SUMMARY:Series', 'SUMMARY:Newer');
    if (change === 'deleted') server.objects.delete(EVENT_HREF);
    else server.seed(EVENT_HREF, other);
    expect(await undo(token)).toMatchObject({ status: 409, code: 'UNDO_CHANGED' });
    expect(server.objects.get(EVENT_HREF)?.rawIcs).toBe(change === 'deleted' ? undefined : other);
    expect(await undo(token)).toMatchObject({ status: 410, code: 'UNDO_EXPIRED' });
  });

  it('leaves an open conflict alone', async () => {
    const token = await removeOccurrence();
    handle.db.update(calendarObjects).set({ syncStatus: 'conflict' }).where(eq(calendarObjects.href, EVENT_HREF)).run();
    server.log = [];
    expect(await undo(token)).toMatchObject({ status: 409, code: 'UNDO_CHANGED' });
    expect(server.log).toEqual([]);
  });

  it('expires, and keeps only a bounded number of deletions per account', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const token = await remove('todos/task');
    vi.advanceTimersByTime(UNDO_TTL_MS);
    expect(await undo(token)).toMatchObject({ status: 410, code: 'UNDO_EXPIRED' });

    const first = await remove('events/series');
    for (let i = 0; i < MAX_UNDO_PER_ACCOUNT; i++) {
      server.seed(TASK_HREF, TASK);
      await syncAccount(handle.db, user.accountId, { appSecret: 'x'.repeat(40), client: server });
      expect(await remove('todos/task')).toBeTruthy();
    }
    expect((await undo(first)).status).toBe(410);
    expect(server.log).toEqual([]);
  });

  it('belongs to one account and requires a session', async () => {
    const token = await remove('todos/task');
    const other = await login('second');
    expect(other.accountId).not.toBe(user.accountId);
    expect(await undo(token, other.cookie)).toMatchObject({ status: 410, code: 'UNDO_EXPIRED' });
    expect((await undo(token, 'calvora_session=invalid')).status).toBe(401);
    expect(server.log).toEqual([]);
    expect((await undo(token)).status).toBe(200);
  });

  it('ignores calendar data from the client and rejects a malformed token', async () => {
    expect((await undo('short')).status).toBe(400);
    expect((await undo(undefined)).status).toBe(400);
    const token = await remove('todos/task');
    await undo(token, user.cookie, { ics: 'evil', href: '/u/else.ics' });
    expect([...server.objects]).toEqual([[EVENT_HREF, expect.anything()], [TASK_HREF, { etag: 'e3', rawIcs: TASK }]]);
  });

  it('checks the calendar again before writing', async () => {
    const token = await remove('todos/task');
    handle.db.update(calendars).set({ readOnly: true }).run();
    expect((await undo(token)).status).toBe(400);
    handle.db.delete(calendars).run();
    expect((await undo(token)).status).toBe(404);
    expect(server.log).toEqual([]);
  });

  it('waits for a running calendar operation', async () => {
    const token = await remove('todos/task');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const list = server.listCalendars.bind(server);
    vi.spyOn(server, 'listCalendars').mockImplementationOnce(async () => { await gate; return list(); });
    const sync = syncAccount(handle.db, user.accountId, { appSecret: 'x'.repeat(40), client: server });
    const pending = undo(token);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(server.log).toEqual([]);
    release();
    await sync;
    expect((await pending).status).toBe(200);
  });
});

describe('deletions without undo', () => {
  it('are meetings, whose restoration could send invitations', async () => {
    const meeting = SERIES.replace('SUMMARY:Series', 'SUMMARY:Series\r\nORGANIZER:mailto:a@example.org\r\nATTENDEE:mailto:b@example.org');
    handle.db.update(calendarObjects).set({ rawIcs: meeting }).where(eq(calendarObjects.href, EVENT_HREF)).run();
    expect(await removeOccurrence()).toBeUndefined();
    expect(await remove('events/series')).toBeUndefined();
  });

  it('are those whose deleted or remaining version is not certain', async () => {
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementationOnce(async (...args) => ({ ...await put(...args), etagUncertain: true }));
    expect(await removeOccurrence()).toBeUndefined();
    vi.spyOn(server, 'putObject').mockImplementationOnce(async (...args) => ({ ...await put(...args), etag: null }));
    expect(await remove('events/series', { scope: 'this', recurrenceId: '2027-01-18T09:00:00.000Z' })).toBeUndefined();
    // A newer ETag from the client deletes a version that is not the cached one.
    server.seed(TASK_HREF, TASK.replace('SUMMARY:Task', 'SUMMARY:Newer'));
    expect(await remove('todos/task', { etag: server.objects.get(TASK_HREF)!.etag })).toBeUndefined();
  });
});
