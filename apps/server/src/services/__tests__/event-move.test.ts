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
import { moveEvent } from '../event.service.js';

const ENV: EnvConfig = {
  NODE_ENV: 'test', PORT: 3001, HOST: '127.0.0.1', DB_PATH: ':memory:',
  APP_SECRET: 'test-app-secret-for-calvora-unit-tests-1234567890',
  CORS_ORIGIN: 'http://localhost:5173', SESSION_TTL_DAYS: 7, COOKIE_SECURE: false,
};

const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Other//App//EN',
  'BEGIN:VEVENT', 'UID:series-1', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Series',
  'DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=4',
  'EXDATE:20270118T090000Z', 'X-CUSTOM;X-P=1:kept', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:series-1', 'DTSTAMP:20270101T000000Z', 'SUMMARY:Moved occurrence',
  'RECURRENCE-ID:20270111T090000Z', 'DTSTART:20270111T120000Z', 'DTEND:20270111T130000Z', 'END:VEVENT',
  'END:VCALENDAR', '',
].join('\r\n');
const SOURCE = '/u/work/original-name.ics';
const TARGET = '/u/home/series-1.ics';

const collection = (href: string, patch: Partial<RemoteCalendar> = {}): RemoteCalendar => ({
  href, displayName: href, description: null, color: '#3b82f6', timezone: 'UTC',
  supportsVevent: true, supportsVtodo: true, readOnly: false, ctag: null, syncToken: null, ...patch,
});

class FakeServer implements ICaldavClient {
  objects = new Map<string, { etag: string; rawIcs: string }>();
  collections = [collection('/u/work/'), collection('/u/home/'),
    collection('/u/shared/', { readOnly: true }), collection('/u/tasks/', { supportsVevent: false })];
  log: string[] = [];
  seq = 0;

  seed(href: string, rawIcs = ICS) {
    this.objects.set(href, { etag: `e${++this.seq}`, rawIcs });
  }
  async discover() { return { principalUrl: '/u/', calendarHomeUrl: '/u/' }; }
  async listCalendars() { return this.collections; }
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
    this.log.push(`PUT ${href} ${options.ifNoneMatch ? 'If-None-Match' : `If-Match ${options.ifMatch}`}`);
    if (options.ifNoneMatch && this.objects.has(href)) throw new CaldavPreconditionError(href, null);
    this.seed(href, rawIcs);
    return { href, etag: this.objects.get(href)!.etag };
  }
  async deleteObject(href: string, options: { ifMatch?: string | null } = {}) {
    this.log.push(`DELETE ${href} ${options.ifMatch}`);
    if (options.ifMatch !== this.objects.get(href)?.etag) throw new CaldavPreconditionError(href, options.ifMatch ?? null);
    this.objects.delete(href);
  }
}

let server: FakeServer;
let handle: DatabaseHandle;
let app: ReturnType<typeof createApp>;
let cookie: string;
let ids: Record<string, string>;
let accountId: string;

async function login(username: string) {
  const response = await app.request('/api/auth/connect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverUrl: 'http://dav.local', username, password: 'p', timezone: 'UTC' }),
  });
  expect(response.status).toBe(200);
  const body = await response.json() as { account: { id: string }; calendars: Array<{ id: string; href: string }> };
  return {
    cookie: response.headers.get('set-cookie')!.split(';')[0]!,
    accountId: body.account.id,
    ids: Object.fromEntries(body.calendars.map(c => [c.href.split('/')[2]!, c.id])),
  };
}

async function move(body: Record<string, unknown> = {}, as = cookie) {
  const response = await app.request('/api/events/series-1/move', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: as },
    body: JSON.stringify({ calendarId: ids.work, targetCalendarId: ids.home, ...body }),
  });
  const json = await response.json() as { event?: { calendarId: string }; error?: { code: string } };
  return { status: response.status, code: json.error?.code, event: json.event };
}

const cached = () => handle.db.select().from(calendarObjects).all()
  .map(row => `${row.calendarId === ids.work ? 'work' : 'home'} ${row.href}`).sort();

beforeEach(async () => {
  server = new FakeServer();
  server.seed(SOURCE);
  handle = createDatabase(':memory:');
  app = createApp({ db: handle.db, env: ENV, clientFactory: () => server });
  ({ cookie, ids, accountId } = await login('first'));
  expect(cached()).toEqual([`work ${SOURCE}`]);
  server.log = [];
});
afterEach(() => handle.close());

describe('moving an event to another calendar', () => {
  it('copies the exact resource, then deletes the source conditionally', async () => {
    const result = await move({ etag: 'e1' });
    expect(result).toMatchObject({ status: 200, event: { calendarId: ids.home } });
    expect(server.log).toEqual([`PUT ${TARGET} If-None-Match`, `DELETE ${SOURCE} e1`]);
    expect([...server.objects]).toEqual([[TARGET, { etag: 'e2', rawIcs: ICS }]]);
    expect(cached()).toEqual([`home ${TARGET}`]);
  });

  it('refuses read-only, unsupported, identical and unknown calendars without writing', async () => {
    for (const target of ['shared', 'tasks', 'work']) {
      expect((await move({ targetCalendarId: ids[target] })).status).toBe(400);
    }
    expect((await move({ targetCalendarId: 'missing' })).status).toBe(404);
    handle.db.update(calendars).set({ readOnly: true }).where(eq(calendars.id, ids.work!)).run();
    expect((await move()).status).toBe(400);
    expect(server.log).toEqual([]);
  });

  it('isolates accounts in both directions', async () => {
    const other = await login('second');
    expect((await move({}, other.cookie)).status).toBe(404);
    expect((await move({ targetCalendarId: other.ids.home })).status).toBe(404);
    expect((await move({ calendarId: other.ids.work })).status).toBe(404);
    expect(server.log).toEqual([]);
  });

  it('refuses a meeting, whose deletion could notify its participants', async () => {
    handle.db.update(calendarObjects).set({ rawIcs: ICS.replace('SUMMARY:Series',
      'SUMMARY:Series\r\nORGANIZER:mailto:a@example.org\r\nATTENDEE:mailto:b@example.org') }).run();
    expect(await move()).toMatchObject({ status: 400, code: 'MOVE_MEETING' });
    expect(server.log).toEqual([]);
  });

  it('refuses an event in conflict and a version the user has not seen', async () => {
    expect(await move({ etag: 'older' })).toMatchObject({ status: 409, code: 'MOVE_SOURCE_CHANGED' });
    handle.db.update(calendarObjects).set({ syncStatus: 'conflict' }).run();
    expect(await move()).toMatchObject({ status: 409, code: 'MOVE_NOT_SYNCED' });
    expect(server.log).toEqual([]);
  });

  it.each([SOURCE, null])('stops before writing when the source changed or vanished upstream', async (href) => {
    if (href) server.seed(href, ICS.replace('SUMMARY:Series', 'SUMMARY:Remote edit'));
    else server.objects.delete(SOURCE);
    expect(await move()).toMatchObject({ status: 409, code: 'MOVE_SOURCE_CHANGED' });
    expect(server.log).toEqual([]);
  });

  it.each(['/u/home/series-1.ics', '/u/home/unrelated.ics'])('never overwrites the UID already stored as %s', async (href) => {
    server.seed(href, ICS.replace('SUMMARY:Series', 'SUMMARY:Other'));
    const before = new Map(server.objects);
    expect(await move()).toMatchObject({ status: 409, code: 'MOVE_TARGET_EXISTS' });
    expect(server.objects).toEqual(before);
    expect(server.log).toEqual([]);
  });

  it('relies on If-None-Match when a copy appears after the check', async () => {
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementation(async (href, ics, options) => {
      server.seed(href, 'someone else');
      return put(href, ics, options);
    });
    expect(await move()).toMatchObject({ status: 409, code: 'MOVE_TARGET_EXISTS' });
    expect(server.objects.get(TARGET)!.rawIcs).toBe('someone else');
    expect(server.objects.has(SOURCE)).toBe(true);
  });

  it('does not write when the target cannot be checked', async () => {
    vi.spyOn(server, 'listObjectEtags').mockRejectedValue(new CaldavNetworkError('down'));
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_TARGET_UNVERIFIED' });
    expect(server.log).toEqual([]);
  });

  it('keeps the source when the target refuses the copy', async () => {
    vi.spyOn(server, 'putObject').mockRejectedValue(new CaldavAuthError());
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_TARGET_REFUSED' });
    expect([...server.objects.keys()]).toEqual([SOURCE]);
    expect(cached()).toEqual([`work ${SOURCE}`]);
  });

  it('reports an interrupted copy without deleting anything', async () => {
    vi.spyOn(server, 'putObject').mockImplementation(async (href, ics) => {
      server.seed(href, ics);
      throw new CaldavNetworkError('timeout');
    });
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_UNCONFIRMED' });
    expect([...server.objects.keys()].sort()).toEqual([TARGET, SOURCE].sort());
    expect(server.log).toEqual([]);
  });

  it('withdraws a copy that lost part of the series', async () => {
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementation((href, ics, options) =>
      put(href, ics.replace(/EXDATE.*\r\n/, ''), options));
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_TARGET_REFUSED' });
    expect([...server.objects.keys()]).toEqual([SOURCE]);
  });

  it('withdraws the copy when the source changes before its deletion', async () => {
    const put = server.putObject.bind(server);
    vi.spyOn(server, 'putObject').mockImplementation(async (...args) => {
      const result = await put(...args);
      server.seed(SOURCE, ICS.replace('SUMMARY:Series', 'SUMMARY:Remote edit'));
      return result;
    });
    expect(await move()).toMatchObject({ status: 409, code: 'MOVE_SOURCE_CHANGED' });
    expect([...server.objects.keys()]).toEqual([SOURCE]);
    expect(server.objects.get(SOURCE)!.rawIcs).toContain('Remote edit');
    expect(cached()).toEqual([`work ${SOURCE}`]);
  });

  const failSourceDelete = (error: Error, first?: () => void) => {
    const remove = server.deleteObject.bind(server);
    vi.spyOn(server, 'deleteObject').mockImplementation(async (href, options) => {
      if (href !== SOURCE) return remove(href, options);
      first?.();
      throw error;
    });
  };

  it('withdraws the copy when the source may not be deleted', async () => {
    failSourceDelete(new CaldavAuthError());
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_SOURCE_REFUSED' });
    expect([...server.objects.keys()]).toEqual([SOURCE]);
  });

  it('keeps and shows both copies when the deletion is uncertain', async () => {
    failSourceDelete(new CaldavNetworkError('timeout'));
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_PARTIAL' });
    expect([...server.objects.keys()].sort()).toEqual([TARGET, SOURCE].sort());
    expect(cached()).toEqual([`home ${TARGET}`, `work ${SOURCE}`]);
  });

  it('keeps both when the refused copy cannot be withdrawn', async () => {
    vi.spyOn(server, 'deleteObject').mockRejectedValue(new CaldavAuthError());
    expect(await move()).toMatchObject({ status: 502, code: 'MOVE_PARTIAL' });
    expect(server.objects.size).toBe(2);
  });

  it('completes when the deletion happened but its response was lost', async () => {
    failSourceDelete(new CaldavNetworkError('timeout'), () => server.objects.delete(SOURCE));
    expect((await move()).status).toBe(200);
    expect([...server.objects.keys()]).toEqual([TARGET]);
    expect(cached()).toEqual([`home ${TARGET}`]);
  });

  it('runs between syncs, not during one', async () => {
    const account = handle.db.select().from(accounts).where(eq(accounts.id, accountId)).get()!;
    const order: string[] = [];
    const list = server.listCalendars.bind(server);
    vi.spyOn(server, 'listCalendars').mockImplementation(async () => {
      order.push('sync starts');
      await new Promise(resolve => setTimeout(resolve, 10));
      return list();
    });
    const sync = syncAccount(handle.db, accountId, { appSecret: ENV.APP_SECRET, client: server })
      .then(() => order.push('sync ends'));
    const moved = moveEvent(handle.db, account, 'series-1',
      { calendarId: ids.work!, targetCalendarId: ids.home! }, { appSecret: ENV.APP_SECRET, client: server })
      .then(() => order.push('moved'));
    await Promise.all([sync, moved]);
    expect(order).toEqual(['sync starts', 'sync ends', 'moved']);
  });
});

describe('recurrence preview', () => {
  const preview = async (query: Record<string, string>, as = cookie) => {
    const response = await app.request(`/api/events/recurrence-preview?${new URLSearchParams(query)}`, { headers: { Cookie: as } });
    return { status: response.status, body: await response.json() as { startsUtcMs: number[]; hasMore: boolean } };
  };
  const days = (ms: number[]) => ms.map(value => new Date(value).toISOString().slice(0, 10));
  const fresh = { start: '2027-01-05T09:00:00Z', end: '2027-01-05T10:00:00Z', timezone: 'Europe/Warsaw' };

  it.each([
    ['FREQ=MONTHLY;BYDAY=-1FR', ['2027-01-29', '2027-02-26', '2027-03-26', '2027-04-30', '2027-05-28']],
    ['FREQ=MONTHLY;BYDAY=2TU', ['2027-01-12', '2027-02-09', '2027-03-09', '2027-04-13', '2027-05-11']],
    ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1', ['2027-02-01', '2027-03-01', '2027-04-01', '2027-05-03', '2027-06-01']],
  ])('lists five dates of %s', async (rrule, expected) => {
    const { status, body } = await preview({ ...fresh, rrule });
    expect(status).toBe(200);
    expect(days(body.startsUtcMs)).toEqual(expected);
    expect(body.hasMore).toBe(true);
  });

  it('starts from the saved series and keeps its exceptions', async () => {
    const { body } = await preview({ calendarId: ids.work!, uid: 'series-1', rrule: 'FREQ=WEEKLY;COUNT=5' });
    expect(body).toMatchObject({ hasMore: false });
    expect(days(body.startsUtcMs)).toEqual(['2027-01-04', '2027-01-11', '2027-01-25', '2027-02-01']);
    expect(server.log).toEqual([]);
  });

  it.each(['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'FREQ=DAILY;INTERVAL=7;BYDAY=MO', 'nonsense', 'FREQ=NEVER',
    'FREQ=MONTHLY;BYDAY=9MO'])('refuses %s without hanging', async (rrule) => {
    expect((await preview({ ...fresh, rrule })).status).toBe(400);
  });

  it('refuses to save a rule that never occurs', async () => {
    const response = await app.request('/api/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ ...fresh, calendarId: ids.work, summary: 'x', rrule: 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30' }),
    });
    expect(response.status).toBe(400);
    expect(server.log).toEqual([]);
  });

  it('lists the last all-day date west of UTC', async () => {
    const created = await app.request('/api/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ calendarId: ids.work, summary: 'Days off', isAllDay: true, timezone: 'America/New_York',
        start: '2027-07-05T00:00:00Z', end: '2027-07-06T00:00:00Z', rrule: 'FREQ=DAILY;UNTIL=20270707' }),
    });
    expect(created.status).toBe(201);
    const list = async (day: number) => {
      const response = await app.request(`/api/events?${new URLSearchParams({ tz: 'America/New_York',
        start: `2027-07-0${day}T04:00:00Z`, end: `2027-07-0${day + 1}T04:00:00Z` })}`, { headers: { Cookie: cookie } });
      return (await response.json() as { occurrences: Array<{ start: string }> }).occurrences.map(o => o.start);
    };
    expect(await list(7)).toEqual(['2027-07-07']);
    expect(await list(8)).toEqual([]);
  });

  it('requires a session and hides other accounts', async () => {
    const other = await login('second');
    const query = { calendarId: ids.work!, uid: 'series-1', rrule: 'FREQ=DAILY' };
    expect((await preview(query, other.cookie)).status).toBe(404);
    expect((await preview(query, '')).status).toBe(401);
  });
});
