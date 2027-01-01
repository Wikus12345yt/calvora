import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import ICAL from 'ical.js';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { createDatabase, type DatabaseHandle } from '../db/client.js';
import { accounts, calendarObjects, calendars, sessions } from '../db/schema.js';
import { hashSessionToken } from '../services/auth.service.js';
import { upsertCalendarObjectWithProjection } from '../services/projection.js';

const zone = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Warsaw',
  'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT', 'END:VTIMEZONE',
];
function wrap(lines: string[]) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//Calendar//EN', ...zone,
    ...lines, 'END:VCALENDAR', ''].join('\r\n');
}
const series = wrap([
  'BEGIN:VEVENT', 'UID:weekly@example.org', 'DTSTAMP:20260101T100000Z',
  'DTSTART;TZID=Europe/Warsaw:20260105T100000', 'DTEND;TZID=Europe/Warsaw:20260105T110000',
  'SUMMARY:Łódź — spotkanie', 'RRULE:FREQ=WEEKLY;COUNT=4',
  'EXDATE;TZID=Europe/Warsaw:20260119T100000', 'X-VENDOR-DATA:preserve-me',
  'ATTENDEE;CN=Alice:mailto:alice@example.org', 'BEGIN:VALARM', 'ACTION:DISPLAY',
  'DESCRIPTION:Reminder', 'TRIGGER:-PT15M', 'END:VALARM', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:weekly@example.org', 'DTSTAMP:20260102T100000Z',
  'RECURRENCE-ID;TZID=Europe/Warsaw:20260112T100000',
  'DTSTART;TZID=Europe/Warsaw:20260112T120000', 'SUMMARY:Rescheduled', 'END:VEVENT',
]);
const task = wrap(['BEGIN:VTODO', 'UID:task@example.org', 'DTSTAMP:20260101T100000Z',
  'SUMMARY:Pack', 'STATUS:COMPLETED', 'X-TASK-FIELD:keep', 'END:VTODO']);

let handle: DatabaseHandle;
let app: ReturnType<typeof createApp>;
const clientFactory = vi.fn(() => { throw new Error('Exports must not contact the DAV server'); });

beforeEach(() => {
  clientFactory.mockClear();
  handle = createDatabase(':memory:');
  const { db } = handle;
  app = createApp({ db, clientFactory, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() }) });
  const now = Date.now();
  for (const id of ['work', 'other']) {
    db.insert(accounts).values({ id, username: id, serverUrl: 'https://dav.example.org/',
      calendarHomeUrl: '/', principalUrl: '/', encryptedPassword: '', passwordTag: '', passwordIv: '',
      createdAt: now, updatedAt: now }).run();
    db.insert(sessions).values({ id, accountId: id, tokenHash: hashSessionToken(id),
      createdAt: now, lastSeenAt: now, expiresAt: now + 60_000 }).run();
  }
  for (const id of ['work', 'other', 'archive']) {
    db.insert(calendars).values({ id, accountId: id === 'other' ? 'other' : 'work',
      displayName: `Team ${id}`, href: `/${id}/`, supportsVtodo: true,
      readOnly: id === 'archive', visible: id !== 'archive', createdAt: now, updatedAt: now }).run();
  }
});
afterEach(() => {
  handle.close();
  expect(clientFactory).not.toHaveBeenCalled();
});

function seed(calendarId: string, rawIcs: string) {
  return upsertCalendarObjectWithProjection(handle.db, {
    calendarId, href: `/${calendarId}/${crypto.randomUUID()}.ics`, rawIcs, etag: 'etag',
  }).objectId;
}
function path(calendarId: string, eventId?: string) {
  return `/api/calendars/${calendarId}${eventId ? `/events/${eventId}` : ''}/export.ics`;
}
function get(url: string, account = 'work') {
  return app.request(url, { headers: { cookie: `calvora_session=${account}` } });
}
async function attachment(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/^text\/calendar;\s*charset=utf-8/i);
  expect(response.headers.get('content-disposition')).toMatch(/^attachment;\s*filename="[\w.-]+\.ics"/i);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  return response.text();
}

describe('authenticated iCalendar downloads', () => {
  it('returns a structured error instead of an invalid empty calendar attachment', async () => {
    const response = await get(path('work'));
    expect(response.status).toBe(409);
    expect(response.headers.has('content-disposition')).toBe(false);
    expect(await response.json()).toMatchObject({ error: { code: 'EMPTY_CALENDAR' } });
  });

  it.each(['pending_create', 'pending_update', 'pending_delete'] as const)(
    'blocks incomplete exports while a resource is %s', async syncStatus => {
      const id = seed('work', series);
      handle.db.update(calendarObjects).set({ syncStatus }).where(eq(calendarObjects.id, id)).run();
      for (const url of [path('work'), path('work', id)]) {
        const response = await get(url);
        expect(response.status).toBe(409);
        expect(response.headers.has('content-disposition')).toBe(false);
        expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_NOT_SYNCED' } });
      }
    },
  );

  it.each(['syncing', 'error'] as const)('does not present a partial snapshot as a full calendar during %s', async lastSyncStatus => {
    const id = seed('work', series);
    handle.db.update(accounts).set({ lastSyncStatus }).where(eq(accounts.id, 'work')).run();
    const response = await get(path('work'));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_SYNC_INCOMPLETE' } });
    expect(await attachment(await get(path('work', id)))).toBe(series);
  });

  it('rejects malformed or mixed-UID cached resources without exposing their contents', async () => {
    const id = seed('work', series);
    for (const rawIcs of ['not an iCalendar PRIVATE', series.replace('UID:weekly@example.org', 'UID:PRIVATE')]) {
      handle.db.update(calendarObjects).set({ rawIcs }).where(eq(calendarObjects.id, id)).run();
      for (const url of [path('work'), path('work', id)]) {
        const response = await get(url);
        expect(response.status).toBe(409);
        expect(response.headers.has('content-disposition')).toBe(false);
        expect(await response.text()).not.toContain('PRIVATE');
      }
    }
  });

  it('checks the byte limit before parsing a large resource', async () => {
    const id = seed('work', series);
    handle.db.update(calendarObjects).set({ rawIcs: 'Ł'.repeat(8 * 1024 * 1024 + 1) })
      .where(eq(calendarObjects.id, id)).run();
    const response = await get(path('work'));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_TOO_LARGE' } });
  });

  it('exports the original cached event resource with its whole series, not the current form or one occurrence', async () => {
    const id = seed('archive', series);
    seed('archive', task);
    expect(await attachment(await get(path('archive', id)))).toBe(series);
    expect(handle.db.select().from(calendarObjects).where(eq(calendarObjects.id, id)).get()?.rawIcs).toBe(series);
  });

  it('merges just the selected calendar into a single VCALENDAR and deduplicates identical timezone definitions', async () => {
    seed('work', series);
    seed('work', task);
    seed('archive', series.replace('Rescheduled', 'Private archive'));
    seed('other', task.replace('Pack', 'Private task'));
    const data = await attachment(await get(path('work')));
    expect(data.match(/^BEGIN:VCALENDAR$/gm)).toHaveLength(1);
    expect(data.match(/^END:VCALENDAR$/gm)).toHaveLength(1);
    expect(data.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(data).not.toMatch(/Private archive|Private task/);
    const result = new ICAL.Component(ICAL.parse(data));
    expect(result.getFirstPropertyValue('version')).toBe('2.0');
    expect(result.getAllProperties('prodid')).toHaveLength(1);
    expect(result.getAllSubcomponents('vtimezone')).toHaveLength(1);
    expect(result.getFirstSubcomponent('vtimezone')?.getFirstPropertyValue('tzid')).toBe('Europe/Warsaw');
    for (const [type, source] of [['vevent', series], ['vtodo', task]] as const) {
      const original = new ICAL.Component(ICAL.parse(source));
      expect(result.getAllSubcomponents(type).map(c => c.toJSON()))
        .toEqual(original.getAllSubcomponents(type).map(c => c.toJSON()));
    }
  });

  it('requires authentication and scopes both the collection and the object to their owner', async () => {
    const id = seed('work', series);
    const taskId = seed('work', task);
    const otherId = seed('other', series);
    for (const url of [path('work'), path('work', id)]) {
      expect((await app.request(url)).status).toBe(401);
      expect((await get(url, 'expired')).status).toBe(401);
      expect((await get(url, 'other')).status).toBe(404);
    }
    for (const url of [path('missing'), path('work', otherId), path('archive', id), path('work', taskId)]) {
      const response = await get(url);
      expect(response.status).toBe(404);
      expect(response.headers.has('content-disposition')).toBe(false);
      expect(await response.text()).not.toContain('BEGIN:VCALENDAR');
    }
  });

  it('does not silently export a conflicting local draft or a partial calendar', async () => {
    const id = seed('work', series);
    seed('work', task);
    handle.db.update(calendarObjects).set({ syncStatus: 'conflict', conflictRemoteIcs: 'private remote data' })
      .where(eq(calendarObjects.id, id)).run();
    for (const url of [path('work'), path('work', id)]) {
      const response = await get(url);
      expect(response.status).toBe(409);
      expect(response.headers.has('content-disposition')).toBe(false);
      expect(await response.text()).not.toMatch(/private remote data|weekly@example.org|BEGIN:VCALENDAR/);
    }
  });

  it('refuses to merge incompatible definitions of the same timezone rather than changing event times', async () => {
    const id = seed('work', series);
    const taskId = seed('work', task);
    handle.db.update(calendarObjects).set({ rawIcs: task.replace('TZOFFSETTO:+0100', 'TZOFFSETTO:+0030') })
      .where(eq(calendarObjects.id, taskId)).run();
    const response = await get(path('work'));
    expect(response.status).toBe(409);
    expect(response.headers.has('content-disposition')).toBe(false);
    expect(await attachment(await get(path('work', id)))).toBe(series);
  });
});
