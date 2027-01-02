import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchResponseSchema } from '@calvora/shared';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { createDatabase, type DatabaseHandle } from '../db/client.js';
import { accounts, calendars, sessions } from '../db/schema.js';
import { hashSessionToken } from '../services/auth.service.js';
import { upsertCalendarObjectWithProjection } from '../services/projection.js';

let handle: DatabaseHandle;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  handle = createDatabase(':memory:');
  const { db } = handle;
  app = createApp({ db, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() }) });
  const now = Date.now();
  for (const id of ['work', 'other']) {
    db.insert(accounts).values({ id, username: id, serverUrl: 'https://dav.example.org/',
      calendarHomeUrl: '/', principalUrl: '/', encryptedPassword: '', passwordTag: '', passwordIv: '',
      createdAt: now, updatedAt: now }).run();
    db.insert(sessions).values({ id, tokenHash: hashSessionToken(id), accountId: id,
      expiresAt: now + 60_000, createdAt: now, lastSeenAt: now }).run();
  }
  for (const id of ['work', 'other', 'hidden']) {
    db.insert(calendars).values({ id, accountId: id === 'other' ? id : 'work', displayName: id,
      href: `/${id}/`, visible: id !== 'hidden', supportsVtodo: true, createdAt: now, updatedAt: now }).run();
  }
});
afterEach(() => handle.close());

function seed(calendarId: string, type: 'VEVENT' | 'VTODO', summary: string, props: string[] = [], deleted = false) {
  const uid = crypto.randomUUID();
  return upsertCalendarObjectWithProjection(handle.db, {
    calendarId, href: `/${calendarId}/${uid}.ics`, etag: 'etag', syncStatus: deleted ? 'pending_delete' : 'synced',
    rawIcs: ['BEGIN:VCALENDAR', 'VERSION:2.0', `BEGIN:${type}`, `UID:${uid}`, 'DTSTAMP:20260601T100000Z',
      `SUMMARY:${summary}`, ...props, `END:${type}`, 'END:VCALENDAR', ''].join('\r\n'),
  });
}

function request(q: string, account = 'work') {
  return app.request(`/api/search?${new URLSearchParams({ q })}`, {
    headers: { cookie: `calvora_session=${account}` },
  });
}
function query(params: Record<string, string>) {
  return app.request(`/api/search?${new URLSearchParams(params)}`, { headers: { cookie: 'calvora_session=work' } });
}
async function names(params: Record<string, string>) {
  const res = await query(params);
  expect(res.status).toBe(200);
  return SearchResponseSchema.parse(await res.json()).results.map(r => r.summary).sort();
}
async function search(q: string, account?: string) {
  const res = await request(q, account);
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toContain('no-store');
  return SearchResponseSchema.parse(await res.json());
}

describe('cached calendar search', () => {
  it('requires a valid session and a bounded non-blank term', async () => {
    expect((await app.request('/api/search?q=meeting')).status).toBe(401);
    expect((await request('meeting', 'invalid')).status).toBe(401);
    for (const term of [' ', ' a ', 'x'.repeat(121)]) expect((await request(term)).status).toBe(400);
    expect((await search('x'.repeat(120))).results).toEqual([]);
  });

  it('scopes both branches to the session, hiding deleted objects and invisible events', async () => {
    for (const cal of ['work', 'other', 'hidden']) {
      seed(cal, 'VEVENT', `Common event ${cal}`, ['DTSTART:20260608T110000Z']);
      seed(cal, 'VTODO', `Common task ${cal}`);
    }
    seed('work', 'VTODO', 'Common deleted task', [], true);
    seed('work', 'VEVENT', 'Common deleted event', ['DTSTART:20260608T110000Z'], true);
    expect((await search('common')).results.map(r => r.summary).sort()).toEqual([
      'Common event work', 'Common task hidden', 'Common task work',
    ]);
    expect((await search('common', 'other')).results.map(r => r.summary).sort()).toEqual([
      'Common event other', 'Common task other',
    ]);
  });

  it('normalizes Unicode, matches literal punctuation, and returns series projections without raw data', async () => {
    const event = seed('work', 'VEVENT', 'ŁÓDŹ', ['DTSTART;VALUE=DATE:20260610', 'LOCATION:Room 7',
      'DESCRIPTION:100%_done', 'RRULE:FREQ=DAILY;COUNT=4']);
    seed('work', 'VTODO', 'Pack', ['DESCRIPTION:Łódź', 'STATUS:COMPLETED']);
    const results = (await search('  łódź  '.normalize('NFD'))).results;
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ objectId: event.objectId, componentType: 'VEVENT',
      isAllDay: true, atUtcMs: Date.UTC(2026, 5, 10), calendarName: 'work' });
    expect(results[1]).toMatchObject({ summary: 'Pack', atUtcMs: null, componentType: 'VTODO' });
    expect((await search('%_')).results).toHaveLength(1);
    expect((await search("' OR 1=1 --")).results).toEqual([]);
    // Assert the entire wire response: parsing first would strip unexpected private fields.
    const raw = await (await request('room 7')).json();
    expect(raw).toStrictEqual({
      results: [{
        id: expect.any(String), objectId: event.objectId, calendarId: 'work', calendarName: 'work',
        componentType: 'VEVENT', summary: 'ŁÓDŹ', atUtcMs: Date.UTC(2026, 5, 10), isAllDay: true,
      }],
      hasMore: false,
    });
  });

  it('caps results, ranks exact summaries first, and reports truncation accurately', async () => {
    seed('work', 'VTODO', 'Plan');
    for (let i = 1; i < 30; i++) seed('work', 'VTODO', `Plan ${i}`);
    expect((await search('plan')).hasMore).toBe(false);
    seed('work', 'VTODO', 'Plan 30');
    const response = await search('plan');
    expect(response.results).toHaveLength(30);
    expect(response.hasMore).toBe(true);
    expect(response.results[0]?.summary).toBe('Plan');
  });

  it('filters by calendar, type and status without crossing accounts', async () => {
    for (const cal of ['work', 'other', 'hidden']) seed(cal, 'VTODO', `Plan ${cal}`);
    seed('work', 'VTODO', 'Plan done', ['STATUS:COMPLETED']);
    seed('work', 'VTODO', 'Plan dropped', ['STATUS:CANCELLED']);
    seed('work', 'VEVENT', 'Plan event', ['DTSTART:20260608T110000Z']);
    expect(await names({ q: 'plan', calendarIds: 'work,other', type: 'task' })).toEqual(['Plan done', 'Plan dropped', 'Plan work']);
    expect(await names({ q: 'plan', calendarIds: 'other' })).toEqual([]);
    expect(await names({ q: 'plan', calendarIds: "x') OR 1=1 --" })).toEqual([]);
    expect(await names({ type: 'event' })).toEqual(['Plan event']);
    expect(await names({ status: 'open' })).toEqual(['Plan hidden', 'Plan work']);
    expect(await names({ status: 'completed', q: 'plan' })).toEqual(['Plan done']);
    const invalid: Record<string, string>[] = [{}, { q: 'a', type: 'task' }, { type: 'note' }, { q: 'plan', from: '2026-02-30' },
      { q: 'plan', offset: '-1' }, { calendarIds: ',' }];
    for (const bad of invalid) expect((await query(bad)).status).toBe(400);
  });

  it('applies overdue and date ranges in the session timezone, keeping date-only deadlines on their day', async () => {
    handle.db.update(sessions).set({ userTimezone: 'America/New_York' }).run();
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
    seed('work', 'VTODO', 'Late date', [`DUE;VALUE=DATE:${day(-3)}`]);
    seed('work', 'VTODO', 'Late time', [`DUE:${day(-3)}T120000Z`]);
    seed('work', 'VTODO', 'Late done', [`DUE;VALUE=DATE:${day(-3)}`, 'STATUS:COMPLETED']);
    seed('work', 'VTODO', 'Future', [`DUE;VALUE=DATE:${day(3)}`]);
    seed('work', 'VTODO', 'Undated');
    expect(await names({ status: 'overdue' })).toEqual(['Late date', 'Late time']);

    seed('work', 'VTODO', 'Range date', ['DUE;VALUE=DATE:20200610']);
    seed('work', 'VTODO', 'Range time', ['DUE:20200611T030000Z']); // 23:00 on June 10 in New York
    seed('work', 'VEVENT', 'Range long', ['DTSTART:20200608T110000Z', 'DTEND:20200610T120000Z']);
    seed('work', 'VEVENT', 'Range after', ['DTSTART:20200611T040000Z', 'DTEND:20200611T050000Z']);
    seed('work', 'VEVENT', 'Range before', ['DTSTART;VALUE=DATE:20200609']);
    seed('work', 'VEVENT', 'Range series', ['DTSTART:20200101T110000Z', 'RRULE:FREQ=DAILY']);
    seed('work', 'VEVENT', 'Range ended', ['DTSTART:20200101T110000Z', 'RRULE:FREQ=DAILY;UNTIL=20200201T110000Z']);
    expect(await names({ q: 'range', from: '2020-06-10', to: '2020-06-10' }))
      .toEqual(['Range date', 'Range long', 'Range series', 'Range time']);
    const { results } = SearchResponseSchema.parse(await (await query({ q: 'range date' })).json());
    expect(results[0]).toMatchObject({ isAllDay: false, dueIsAllDay: true });
  });

  it('pages through every match once in a stable order and sorts by date', async () => {
    for (let i = 0; i < 65; i++) {
      seed('work', 'VTODO', `Plan ${i}`, i % 2 ? [`DUE:202601${String(1 + (i % 28)).padStart(2, '0')}T100000Z`] : []);
    }
    for (const sort of ['relevance', 'date']) {
      const pages = [];
      for (const offset of ['0', '30', '60']) {
        pages.push(SearchResponseSchema.parse(await (await query({ q: 'plan', sort, offset })).json()));
      }
      expect(pages.map(page => [page.results.length, page.hasMore])).toEqual([[30, true], [30, true], [5, false]]);
      const all = pages.flatMap(page => page.results);
      expect(new Set(all.map(result => result.id)).size).toBe(65);
      if (sort === 'date') {
        const dates = all.map(result => result.atUtcMs ?? Infinity);
        expect(dates).toEqual([...dates].sort((a, b) => a - b));
      }
    }
  });
});
