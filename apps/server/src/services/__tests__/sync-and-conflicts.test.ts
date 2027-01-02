import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { ConflictDtoSchema, type ConflictDto } from '@calvora/shared';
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
    if (options?.ifMatch && existing?.etag !== options.ifMatch) {
      throw new CaldavPreconditionError(
        href,
        options.ifMatch,
        `ETag mismatch: expected ${options.ifMatch}, current ${existing?.etag}`,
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

describe('iCalendar import API', () => {
  const task = ['BEGIN:VTODO', 'UID:packing@example.org', 'DTSTAMP:20260501T080000Z',
    'SUMMARY:Spakować się', 'X-TEST:keep', 'END:VTODO'].join('\r\n');
  const mixed = SAMPLE_EVENT_ICS.replace('END:VCALENDAR', `${task}\r\nEND:VCALENDAR`);

  async function setup() {
    const remote = new InMemoryCaldavServer();
    const { app, db } = setupTestApp(remote);
    const { cookie, body } = await connectAndGetCookie(app);
    const calendar = body.calendars[0]!;
    const put = vi.spyOn(remote, 'putObject');
    const list = vi.spyOn(remote, 'listCalendars');
    const post = (payload: object, preview = false, auth = cookie, id = calendar.id) =>
      app.request(`/api/calendars/${id}/import${preview ? '/preview' : ''}`, {
        method: 'POST', headers: { cookie: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    async function preview(ics = mixed) {
      const response = await post({ ics }, true);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const result = await response.json() as { previewToken: string; items: unknown[] };
      expect(result.previewToken).toBeTruthy();
      return result;
    }
    return { remote, db, app, calendar, cookie, put, list, post, preview };
  }

  const validEvent = [
    'BEGIN:VEVENT', 'UID:validation@example.org', 'DTSTAMP:20280101T080000Z',
    'DTSTART:20280229T100000Z', 'DTEND:20280229T110000Z', 'SUMMARY:Leap day', 'END:VEVENT',
  ].join('\r\n');
  const wrap = (content: string) => [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calvora//Import tests//EN',
    content, 'END:VCALENDAR', '',
  ].join('\r\n');
  const withRule = (rule: string) => validEvent.replace('END:VEVENT', `RRULE:${rule}\r\nEND:VEVENT`);

  it.each([
    ['empty calendar', wrap('')],
    ['missing calendar wrapper', validEvent],
    ['multiple calendars', wrap(validEvent) + wrap(task)],
    ['unterminated calendar', wrap(validEvent).replace('END:VCALENDAR', '')],
    ['incorrect component terminator', wrap(validEvent.replace('END:VEVENT', 'END:VTODO'))],
    ['unsupported component', wrap('BEGIN:VJOURNAL\r\nUID:journal\r\nEND:VJOURNAL')],
    ['missing UID', wrap(validEvent.replace('UID:validation@example.org\r\n', ''))],
    ['empty UID', wrap(validEvent.replace('validation@example.org', '   '))],
    ['two UID properties', wrap(validEvent.replace('UID:', 'UID:other\r\nUID:'))],
    ['missing DTSTART', wrap(validEvent.replace('DTSTART:20280229T100000Z\r\n', ''))],
    ['invalid leap day', wrap(validEvent.replace('DTSTART:20280229', 'DTSTART:20270229'))],
    ['nonexistent month day', wrap(validEvent.replaceAll('20280229', '20280231'))],
    ['invalid hour', wrap(validEvent.replace('T100000Z', 'T280000Z'))],
    ['invalid minute', wrap(validEvent.replace('T100000Z', 'T106000Z'))],
    ['reversed duration', wrap(validEvent.replace('T110000Z', 'T090000Z'))],
    ['conflicting duration', wrap(validEvent.replace('END:VEVENT', 'DURATION:PT1H\r\nEND:VEVENT'))],
    ['zero interval', wrap(withRule('FREQ=DAILY;INTERVAL=0'))],
    ['negative count', wrap(withRule('FREQ=DAILY;COUNT=-1'))],
    ['combined count and until', wrap(withRule('FREQ=DAILY;COUNT=3;UNTIL=20280310T100000Z'))],
    ['impossible until', wrap(withRule('FREQ=DAILY;UNTIL=20280231T100000Z'))],
    ['duplicate master', wrap(`${validEvent}\r\n${validEvent}`)],
    ['mixed component UID', wrap(`${validEvent}\r\n${task.replace('packing@example.org', 'validation@example.org')}`)],
    ['orphan exception', wrap(validEvent.replace('DTSTART:', 'RECURRENCE-ID:20280229T090000Z\r\nDTSTART:'))],
    ['invalid task date after a valid event', wrap(`${validEvent}\r\n${task.replace('END:VTODO', 'DUE:20270229T100000Z\r\nEND:VTODO')}`)],
    ['embedded NUL', wrap(validEvent.replace('Leap day', 'Leap\u0000day'))],
    ['oversized UTF-8 text', wrap(validEvent.replace('Leap day', 'ł'.repeat(132_000)))],
    ['too many resources', wrap(Array.from({ length: 101 }, (_, index) =>
      validEvent.replace('validation@example.org', `event-${index}@example.org`)).join('\r\n'))],
  ])('rejects %s before contacting CalDAV or writing the cache', async (_label, ics) => {
    const { db, post, put, list } = await setup();
    const response = await post({ ics }, true);
    expect([400, 413]).toContain(response.status);
    expect((await response.json() as { error: { code: string } }).error.code).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(db.select().from(calendarObjects).all()).toHaveLength(0);
  });

  it('accepts a leap day, UTF-8 BOM, LF input and folded Unicode text', async () => {
    const { preview, put } = await setup();
    const input = '\uFEFF' + wrap(validEvent.replace('Leap day', 'Łódź — spot\r\n kanie')).replaceAll('\r\n', '\n');
    const result = await preview(input);
    expect(result.items).toMatchObject([{ summary: 'Łódź — spotkanie', status: 'ready' }]);
    expect(put).not.toHaveBeenCalled();
  });

  it('keeps recurrence masters and exceptions in one resource, preserving alarms and custom fields', async () => {
    const { preview, post, put } = await setup();
    const master = withRule('FREQ=WEEKLY;COUNT=4').replace('END:VEVENT', [
      'EXDATE:20280314T100000Z', 'X-TEST-VENDOR:keep', 'BEGIN:VALARM',
      'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Reminder', 'END:VALARM', 'END:VEVENT',
    ].join('\r\n'));
    const override = validEvent.replace('DTSTART:20280229T100000Z',
      'RECURRENCE-ID:20280307T100000Z\r\nDTSTART:20280307T140000Z')
      .replace('DTEND:20280229T110000Z', 'DTEND:20280307T150000Z').replace('Leap day', 'Rescheduled');
    const ics = wrap(`${master}\r\n${override}`);
    const { items, previewToken } = await preview(ics);
    expect(items).toMatchObject([{ summary: 'Leap day', overrides: 1, status: 'ready' }]);
    const result = await post({ ics, previewToken });
    expect(await result.json()).toMatchObject({ items: [{ status: 'imported' }] });
    expect(put).toHaveBeenCalledTimes(1);
    const raw = put.mock.calls[0]![1];
    expect(raw.match(/^BEGIN:VEVENT$/gm)).toHaveLength(2);
    for (const line of ['BEGIN:VALARM', 'TRIGGER:-PT15M', 'X-TEST-VENDOR:keep',
      'RECURRENCE-ID:20280307T100000Z', 'EXDATE:20280314T100000Z']) expect(raw).toContain(line);
  });

  it('previews locally, creates separate conditional resources, indexes them and skips a repeat import', async () => {
    const { remote, db, put, list, post, preview } = await setup();
    const { items, previewToken } = await preview();
    expect(items).toMatchObject([
      { componentType: 'VEVENT', summary: 'Initial Synced Meeting', overrides: 0, status: 'ready' },
      { componentType: 'VTODO', summary: 'Spakować się', overrides: 0, status: 'ready' },
    ]);
    expect(list).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(db.select().from(calendarObjects).all()).toHaveLength(0);
    const response = await post({ ics: mixed, previewToken });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ status: 'imported' }, { status: 'imported' }] });
    expect(put).toHaveBeenCalledTimes(2);
    for (const [href, raw, options] of put.mock.calls) {
      expect(href).toMatch(/^\/testuser\/work\/[a-f0-9-]{36}\.ics$/);
      expect(options).toEqual({ ifNoneMatch: true });
      expect(raw.endsWith('END:VCALENDAR\r\n')).toBe(true);
      expect(raw.match(/^UID:/gm)).toHaveLength(1);
    }
    expect(put.mock.calls[0]![1]).toContain('X-EXTERNAL-TAG:from-apple-calendar');
    expect(put.mock.calls[1]![1]).toContain('X-TEST:keep');
    const rows = db.select().from(calendarObjects).all();
    expect(rows.map(row => row.uid).sort()).toEqual(['packing@example.org', 'seed-ev-1']);
    for (const row of rows) expect(remote.objects.get(row.href)).toMatchObject({ etag: row.etag, rawIcs: row.rawIcs });
    const second = await preview();
    expect(second.items).toMatchObject([{ status: 'duplicate' }, { status: 'duplicate' }]);
    const again = await post({ ics: mixed, previewToken: second.previewToken });
    expect(await again.json()).toMatchObject({ items: [{ status: 'duplicate' }, { status: 'duplicate' }] });
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('requires a valid session and binds confirmation to its file and destination', async () => {
    const { app, post, preview, put, cookie } = await setup();
    const other = await connectAndGetCookie(app, 'someone-else');
    const { previewToken } = await preview();
    for (const mode of [true, false]) {
      const data = mode ? { ics: mixed } : { ics: mixed, previewToken };
      expect((await post(data, mode, '')).status).toBe(401);
      expect((await post(data, mode, other.cookie)).status).toBe(404);
      expect((await post(data, mode, cookie, other.body.calendars[0]!.id)).status).toBe(404);
    }
    expect((await post({ ics: mixed })).status).toBe(400);
    expect((await post({ ics: mixed, previewToken, overwrite: true })).status).toBe(400);
    expect((await post({ ics: SAMPLE_EVENT_ICS, previewToken })).status).toBe(409);
    const changed = await connectAndGetCookie(app);
    expect((await post({ ics: mixed, previewToken }, false, changed.cookie)).status).toBe(409);
    expect(put).not.toHaveBeenCalled();
  });

  it('checks live permission and component support again before any write', async () => {
    const { remote, post, preview, put } = await setup();
    const { previewToken } = await preview();
    remote.calendars[0]!.readOnly = true;
    expect((await post({ ics: mixed, previewToken })).status).toBe(403);
    remote.calendars[0]!.readOnly = false;
    remote.calendars[0]!.supportsVtodo = false;
    expect((await post({ ics: mixed, previewToken })).status).toBe(409);
    expect(put).not.toHaveBeenCalled();
  });

  it('does not duplicate a UID added upstream under an unrelated href after preview', async () => {
    const { remote, post, preview, put } = await setup();
    const { previewToken } = await preview();
    const href = '/testuser/work/phone.ics';
    const original = SAMPLE_EVENT_ICS.replace('Initial Synced Meeting', 'Edited on phone');
    remote.seedObject(href, original);
    const saved = await post({ ics: mixed, previewToken });
    expect(await saved.json()).toMatchObject({ items: [{ status: 'duplicate' }, { status: 'imported' }] });
    expect(put).toHaveBeenCalledTimes(1);
    expect(remote.objects.get(href)?.rawIcs).toBe(original);
  });

  it('does not retry or continue after a successful create with a failed readback', async () => {
    const { remote, db, post, preview, put } = await setup();
    const { previewToken } = await preview();
    vi.spyOn(remote, 'getObject').mockRejectedValueOnce(new CaldavError('Readback unavailable', 502));
    const result = await post({ ics: mixed, previewToken });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ items: [
      { uid: 'seed-ev-1', status: 'unconfirmed' },
      { uid: 'packing@example.org', status: 'skipped' },
    ] });
    expect(put).toHaveBeenCalledTimes(1);
    expect(remote.objects.size).toBe(1);
    expect(db.select().from(calendarObjects).all()).toHaveLength(0);
    // Retry only after explicit user confirmation: upstream discovery finds the earlier write.
    const next = await preview();
    const retry = await post({ ics: mixed, previewToken: next.previewToken });
    expect(await retry.json()).toMatchObject({ items: [{ status: 'duplicate' }, { status: 'imported' }] });
    expect(remote.objects.size).toBe(2);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the server does not return all resources for duplicate checking', async () => {
    const { remote, post, preview, put } = await setup();
    const { previewToken } = await preview();
    remote.seedObject('/testuser/work/phone.ics', SAMPLE_EVENT_ICS);
    vi.spyOn(remote, 'multigetObjects').mockResolvedValueOnce([]);
    const result = await post({ ics: mixed, previewToken });
    expect(result.status).toBe(502);
    expect(put).not.toHaveBeenCalled();
    expect(remote.objects.size).toBe(1);
  });

  it('keeps a previewed duplicate skipped even if it is deleted before confirmation', async () => {
    const { remote, db, post, preview, put } = await setup();
    const initial = await preview(SAMPLE_EVENT_ICS);
    expect((await post({ ics: SAMPLE_EVENT_ICS, previewToken: initial.previewToken })).status).toBe(200);
    const review = await preview();
    expect(review.items).toMatchObject([{ status: 'duplicate' }, { status: 'ready' }]);
    const saved = db.select().from(calendarObjects).get()!;
    remote.objects.delete(saved.href);
    db.delete(calendarObjects).where(eq(calendarObjects.id, saved.id)).run();
    const result = await post({ ics: mixed, previewToken: review.previewToken });
    expect(await result.json()).toMatchObject({ items: [{ status: 'duplicate' }, { status: 'imported' }] });
    expect(put).toHaveBeenCalledTimes(2);
    expect(remote.objects.size).toBe(1);
    expect(db.select().from(calendarObjects).all().map(row => row.uid)).toEqual(['packing@example.org']);
  });

  it('rejects expired previews without contacting CalDAV', async () => {
    const { post, preview, put, list } = await setup();
    const { previewToken } = await preview();
    const originalNow = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(originalNow + 11 * 60_000);
    try {
      const result = await post({ ics: mixed, previewToken });
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ error: { code: 'IMPORT_PREVIEW_STALE' } });
      expect(put).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['events', 'todos'] as const)('can edit and delete imported %s with literal percent escapes in the UID', async kind => {
    const { app, db, calendar, cookie, post, preview, remote } = await setup();
    const uid = `Łódź/100%25-${kind}%2Fexternal@example.org`;
    const ics = kind === 'events'
      ? wrap(validEvent.replace('validation@example.org', uid))
      : wrap(task.replace('packing@example.org', uid));
    const { previewToken } = await preview(ics);
    expect(await (await post({ ics, previewToken })).json()).toMatchObject({ items: [{ uid, status: 'imported' }] });
    const row = db.select().from(calendarObjects).get()!;
    const path = `/api/${kind}/${encodeURIComponent(uid)}`;
    const headers = { cookie, 'Content-Type': 'application/json' };
    const updated = await app.request(path, {
      method: 'PATCH', headers,
      body: JSON.stringify({ calendarId: calendar.id, etag: row.etag, summary: 'Updated after import' }),
    });
    expect(updated.status).toBe(200);
    const edited = db.select().from(calendarObjects).get()!;
    expect(edited.uid).toBe(uid);
    expect(edited.href).toBe(row.href);
    expect(remote.objects.get(row.href)?.rawIcs).toContain('SUMMARY:Updated after import');
    const params = new URLSearchParams({ calendarId: calendar.id, etag: edited.etag! });
    const deleted = await app.request(`${path}?${params}`, { method: 'DELETE', headers });
    expect(deleted.status).toBe(200);
    expect(remote.objects.size).toBe(0);
    expect(db.select().from(calendarObjects).all()).toHaveLength(0);
  });

  it('time-blocks an imported task without decoding its UID twice', async () => {
    const { app, calendar, cookie, post, preview } = await setup();
    const uid = 'Łódź/100%-task%2Fexternal@example.org';
    const ics = wrap(task.replace('packing@example.org', uid));
    const { previewToken } = await preview(ics);
    expect(await (await post({ ics, previewToken })).json()).toMatchObject({ items: [{ uid, status: 'imported' }] });
    const result = await app.request(`/api/todos/${encodeURIComponent(uid)}/time-block`, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceCalendarId: calendar.id, targetCalendarId: calendar.id,
        start: '2028-04-20T09:00:00Z', end: '2028-04-20T09:30:00Z', timezone: 'UTC',
      }),
    });
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ occurrence: { linkedTodoUid: uid, summary: 'Spakować się' } });
  });

  it('keeps confirmed writes and reports a later precondition failure without forcing an overwrite', async () => {
    const { remote, db, post, preview, put } = await setup();
    const { previewToken } = await preview();
    const original = put.getMockImplementation()!;
    put.mockImplementationOnce(original).mockRejectedValueOnce(new CaldavPreconditionError('/private', null));
    const result = await post({ ics: mixed, previewToken });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ items: [{ status: 'imported' }, { status: 'failed' }] });
    expect(put).toHaveBeenCalledTimes(2);
    expect(remote.objects.size).toBe(1);
    expect(db.select().from(calendarObjects).all().map(row => row.uid)).toEqual(['seed-ev-1']);
  });
});

describe('CalDAV Sync Engine, ETag 412 Conflict Handling & REST API', () => {
  it('returns calendars in the same order after login and reload', async () => {
    const mock = new InMemoryCaldavServer();
    const base = mock.calendars[0]!;
    mock.calendars = [
      { ...base, href: '/testuser/z/', displayName: 'Work' },
      { ...base, href: '/testuser/b/', displayName: 'Shared' },
      { ...base, href: '/testuser/a/', displayName: 'Shared' },
    ];
    const { app } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const expected = ['/testuser/a/', '/testuser/b/', '/testuser/z/'];
    expect(body.calendars.map(calendar => calendar.href)).toEqual(expected);
    const response = await app.request('/api/calendars', { headers: { cookie } });
    expect(response.status).toBe(200);
    const reloaded = await response.json() as { calendars: Array<{ href: string }> };
    expect(reloaded.calendars.map(calendar => calendar.href)).toEqual(expected);
  });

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

  it('saves task reminders and drops them with the due date', async () => {
    const mock = new InMemoryCaldavServer();
    const { app } = setupTestApp(mock);
    const { cookie, body } = await connectAndGetCookie(app);
    const calendarId = body.calendars[0]!.id;
    const send = async (method: string, path: string, data: object) => {
      const response = await app.request(`/api/todos${path}`, {
        method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ calendarId, ...data }),
      });
      return { status: response.status, todo: ((await response.json()) as { todo: { uid: string } }).todo };
    };
    expect((await send('POST', '', { summary: 'Task', reminderMinutes: [15] })).status).toBe(400);
    const { todo } = await send('POST', '', { summary: 'Task', due: '2026-07-02T13:00:00Z', reminderMinutes: [15] });
    expect(todo).toMatchObject({ reminderMinutes: [15], otherAlarms: 0 });
    expect((await send('PATCH', `/${todo.uid}`, { reminderMinutes: [0, 60] })).todo).toMatchObject({ reminderMinutes: [0, 60] });
    expect((await send('PATCH', `/${todo.uid}`, { summary: 'Renamed' })).todo).toMatchObject({ reminderMinutes: [0, 60] });
    expect((await send('PATCH', `/${todo.uid}`, { due: null })).todo).toMatchObject({ due: null, reminderMinutes: [], otherAlarms: 0 });
    expect([...mock.objects.values()].some(({ rawIcs }) => rawIcs.includes('VALARM'))).toBe(false);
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

describe('conflict comparison and resolution', () => {
  const HREF = '/testuser/work/series-1.ics';
  const SERIES = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
    'BEGIN:VEVENT', 'UID:series-1', 'DTSTAMP:20260501T080000Z', 'SUMMARY:Standup',
    'DTSTART:20260615T100000Z', 'DTEND:20260615T110000Z', 'RRULE:FREQ=DAILY;COUNT=5',
    'EXDATE:20260617T100000Z', 'X-CUSTOM:keep', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:series-1', 'RECURRENCE-ID:20260616T100000Z', 'DTSTAMP:20260501T080000Z',
    'SUMMARY:Moved standup', 'DTSTART:20260616T120000Z', 'DTEND:20260616T130000Z', 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n');
  const TASK = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', 'BEGIN:VTODO', 'UID:series-1',
    'DTSTAMP:20260501T080000Z', 'SUMMARY:Pack', 'DUE;VALUE=DATE:20260620', 'LOCATION:Home', 'END:VTODO', 'END:VCALENDAR', '',
  ].join('\r\n');

  /** A conflict between `local` in Calvora and `remoteIcs` on the server (null: deleted there). */
  async function setup(remoteIcs: string | null, local = SERIES) {
    const remote = new InMemoryCaldavServer();
    remote.seedObject(HREF, local, 'etag-base');
    const { app, db } = setupTestApp(remote);
    const { cookie } = await connectAndGetCookie(app);
    const row = () => db.select().from(calendarObjects).where(eq(calendarObjects.href, HREF)).get();
    const objectId = row()!.id;
    if (remoteIcs === null) remote.objects.delete(HREF);
    else remote.seedObject(HREF, remoteIcs, 'etag-remote');
    db.update(calendarObjects).set({
      syncStatus: 'conflict', conflictRemoteEtag: remoteIcs && 'etag-remote', conflictRemoteIcs: remoteIcs,
    }).where(eq(calendarObjects.id, objectId)).run();
    const resolve = (resolution: string, auth = cookie) => app.request(`/api/conflicts/${objectId}/resolve`, {
      method: 'POST', headers: { cookie: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ resolution }),
    });
    const list = async (auth = cookie) => (await (await app.request('/api/conflicts', { headers: { cookie: auth } })).json() as
      { conflicts: ConflictDto[] }).conflicts;
    const copies = () => [...remote.objects.values()].filter(object => object.href !== HREF);
    return { remote, app, db, row, objectId, resolve, list, copies, put: vi.spyOn(remote, 'putObject') };
  }

  it('compares readable fields and reports the series with its exceptions', async () => {
    const { list } = await setup(SERIES
      .replace('SUMMARY:Standup', 'SUMMARY:Daily\r\nLOCATION:Room 2')
      .replace('EXDATE:20260617T100000Z\r\n', ''));
    const [conflict] = await list();
    expect(ConflictDtoSchema.parse(conflict)).toEqual(conflict);
    expect(conflict).toMatchObject({
      remoteState: 'present', localSummary: 'Standup', remoteSummary: 'Daily',
      local: { summary: 'Standup', location: null, isSeries: true, exceptionCount: 2, startAtUtc: Date.UTC(2026, 5, 15, 10) },
      remote: { summary: 'Daily', location: 'Room 2', isSeries: true, exceptionCount: 1 },
      differences: ['summary', 'location', 'series'], hiddenDifferences: true,
    });
  });

  it.each([
    ['an override', SERIES.replace('SUMMARY:Moved standup', 'SUMMARY:Renamed once'), [], true],
    ['the rule', SERIES.replace('COUNT=5', 'COUNT=9'), [], true],
    ['a reminder', SERIES.replace('X-CUSTOM:keep', 'X-CUSTOM:keep\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT5M\r\nEND:VALARM'), [], true],
    ['only the title', SERIES.replace('SUMMARY:Standup', 'SUMMARY:Daily'), ['summary'], false],
    ['only bookkeeping', SERIES.replaceAll('DTSTAMP:20260501', 'DTSTAMP:20260601'), [], false],
    ['the timezone of a moved start', SERIES.replace('DTSTART:20260615T100000Z', 'DTSTART;TZID=Europe/Warsaw:20260615T090000'), ['start'], true],
  ])('tells whether %s is a difference the fields do not show', async (_name, ics, differences, hiddenDifferences) => {
    const { list } = await setup(ics);
    expect((await list())[0]).toMatchObject({ differences, hiddenDifferences });
  });

  it('compares tasks by due date and status', async () => {
    const { list } = await setup(TASK.replace('DUE;VALUE=DATE:20260620', 'DUE:20260620T000000Z\r\nSTATUS:COMPLETED'), TASK);
    expect((await list())[0]).toMatchObject({
      local: { dueIsAllDay: true, status: 'NEEDS-ACTION', location: 'Home', isSeries: false },
      remote: { dueIsAllDay: false, status: 'COMPLETED' },
      differences: ['due', 'status'], hiddenDifferences: false,
    });
  });

  it('reports an unreadable server version instead of failing the list', async () => {
    const { list, resolve, row, copies } = await setup('not a calendar');
    expect((await list())[0]).toMatchObject({ remoteState: 'present', remote: null, hiddenDifferences: true });
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await resolve('keep_both')).status).toBe(500);
    expect(copies()).toEqual([]);
    expect(row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES });
  });

  it('calls a version deleted only when the server confirms it', async () => {
    const { remote, list, row } = await setup(null);
    expect((await list())[0]).toMatchObject({ remoteState: 'deleted', remoteIcs: null, remote: null });
    vi.spyOn(remote, 'getObject').mockRejectedValueOnce(new CaldavError('Unreachable', 502));
    expect((await list())[0]).toMatchObject({ remoteState: 'unknown', remoteIcs: null });
    // The version missed by a failed download is stored once the server answers.
    remote.seedObject(HREF, SERIES.replace('SUMMARY:Standup', 'SUMMARY:Alive'), 'etag-alive');
    expect((await list())[0]).toMatchObject({ remoteState: 'present', remoteSummary: 'Alive', remoteEtag: 'etag-alive' });
    expect(row()?.conflictRemoteEtag).toBe('etag-alive');
  });

  it('recreates a deleted item only if it is still missing', async () => {
    const { remote, resolve, put, row } = await setup(null);
    expect((await resolve('keep_local')).status).toBe(200);
    expect(put).toHaveBeenCalledWith(HREF, SERIES, { ifNoneMatch: true });
    expect(remote.objects.get(HREF)?.rawIcs).toBe(SERIES);
    expect(row()).toMatchObject({ syncStatus: 'synced', rawIcs: SERIES, etag: remote.objects.get(HREF)?.etag });
  });

  it('does not overwrite an item that reappears during the recreation', async () => {
    const { remote, resolve, put, row } = await setup(null);
    const other = SERIES.replace('SUMMARY:Standup', 'SUMMARY:Back');
    put.mockImplementationOnce(async () => {
      remote.seedObject(HREF, other, 'etag-back');
      throw new CaldavPreconditionError(HREF, null);
    });
    expect((await resolve('keep_local')).status).toBe(409);
    expect(remote.objects.get(HREF)?.rawIcs).toBe(other);
    expect(row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES, conflictRemoteIcs: other, conflictRemoteEtag: 'etag-back' });
  });

  it('accepts a deletion by removing the local copy, but never on a failed check', async () => {
    const { remote, resolve, put, row, list } = await setup(null);
    const get = vi.spyOn(remote, 'getObject').mockRejectedValueOnce(new CaldavError('Unreachable', 502));
    expect((await resolve('keep_remote')).status).toBe(502);
    expect(row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES });
    get.mockRestore();
    expect((await resolve('keep_both')).status).toBe(400);
    expect((await resolve('keep_remote')).status).toBe(200);
    expect(row()).toBeUndefined();
    expect(await list()).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });

  it.each(['keep_local', 'keep_remote', 'keep_both'])('%s asks again when the server version changed or vanished', async (resolution) => {
    const { remote, resolve, row, put } = await setup(SERIES.replace('SUMMARY:Standup', 'SUMMARY:Seen'));
    const newer = SERIES.replace('SUMMARY:Standup', 'SUMMARY:Newer');
    remote.seedObject(HREF, newer, 'etag-newer');
    expect((await resolve(resolution)).status).toBe(409);
    expect(row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES, conflictRemoteIcs: newer, conflictRemoteEtag: 'etag-newer' });
    remote.objects.delete(HREF);
    expect((await resolve(resolution)).status).toBe(409);
    expect(row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES, conflictRemoteIcs: null });
    expect(put).not.toHaveBeenCalled();
  });

  describe('keep both', () => {
    const REMOTE = SERIES.replace('SUMMARY:Standup', 'SUMMARY:Remote standup');

    it('keeps the server version and saves the whole local series under one new UID', async () => {
      const { remote, resolve, put, row, copies, db } = await setup(REMOTE);
      const response = await resolve('keep_both');
      expect(response.status).toBe(200);
      const { copy } = await response.json() as { copy: { objectId: string; uid: string } };
      expect(put).toHaveBeenCalledTimes(1);
      expect(put.mock.calls[0]![2]).toEqual({ ifNoneMatch: true });
      expect(remote.objects.get(HREF)).toMatchObject({ rawIcs: REMOTE, etag: 'etag-remote' });
      expect(row()).toMatchObject({ uid: 'series-1', syncStatus: 'synced', rawIcs: REMOTE, conflictRemoteIcs: null });
      expect(copies()).toHaveLength(1);
      const saved = copies()[0]!;
      expect(saved.rawIcs.match(/^UID:.*$/gm)).toEqual([`UID:${copy.uid}`, `UID:${copy.uid}`]);
      for (const line of ['RECURRENCE-ID:20260616T100000Z', 'EXDATE:20260617T100000Z', 'X-CUSTOM:keep', 'SUMMARY:Moved standup']) {
        expect(saved.rawIcs).toContain(line);
      }
      expect(db.select().from(calendarObjects).where(eq(calendarObjects.id, copy.objectId)).get())
        .toMatchObject({ uid: copy.uid, syncStatus: 'synced', etag: saved.etag });
      expect((await resolve('keep_both')).status).toBe(400);
      expect(copies()).toHaveLength(1);
    });

    it('leaves the conflict untouched when the copy is refused', async () => {
      const { remote, resolve, put, row, copies } = await setup(REMOTE);
      put.mockRejectedValueOnce(new CaldavError('Forbidden', 403));
      expect((await resolve('keep_both')).status).toBe(502);
      expect(copies()).toEqual([]);
      expect(remote.objects.get(HREF)?.rawIcs).toBe(REMOTE);
      expect(row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES, conflictRemoteIcs: REMOTE });
      expect((await resolve('keep_both')).status).toBe(200);
      expect(copies()).toHaveLength(1);
    });

    async function loseResponse(context: Awaited<ReturnType<typeof setup>>) {
      context.put.mockImplementationOnce(async (...args) => {
        await InMemoryCaldavServer.prototype.putObject.apply(context.remote, args);
        throw new CaldavError('Connection lost', 502);
      });
      expect((await context.resolve('keep_both')).status).toBe(502);
      expect(context.copies()).toHaveLength(1);
      expect(context.row()).toMatchObject({ syncStatus: 'conflict', rawIcs: SERIES });
    }

    it('finds the first copy when retrying after a lost response', async () => {
      const context = await setup(REMOTE);
      await loseResponse(context);
      expect((await context.resolve('keep_both')).status).toBe(200);
      expect(context.copies()).toHaveLength(1);
      expect(context.row()).toMatchObject({ syncStatus: 'synced', rawIcs: REMOTE });
    });

    it('creates another copy when the first one was edited before the retry', async () => {
      const context = await setup(REMOTE);
      await loseResponse(context);
      const first = context.copies()[0]!;
      const edited = first.rawIcs.replace('SUMMARY:Standup', 'SUMMARY:Edited copy');
      context.remote.seedObject(first.href, edited, 'etag-edited');
      expect((await context.resolve('keep_both')).status).toBe(200);
      expect(context.copies()).toHaveLength(2);
      expect(context.remote.objects.get(first.href)?.rawIcs).toBe(edited);
      expect(context.copies().filter(copy => copy.rawIcs.includes('SUMMARY:Standup'))).toHaveLength(1);
    });

    it('keeps an edit made while the copy was being saved', async () => {
      const context = await setup(REMOTE);
      const newer = SERIES.replace('SUMMARY:Standup', 'SUMMARY:Typed meanwhile');
      context.put.mockImplementationOnce(async (...args) => {
        context.db.update(calendarObjects).set({ rawIcs: newer }).where(eq(calendarObjects.id, context.objectId)).run();
        return InMemoryCaldavServer.prototype.putObject.apply(context.remote, args);
      });
      expect((await context.resolve('keep_both')).status).toBe(409);
      expect(context.row()).toMatchObject({ syncStatus: 'conflict', rawIcs: newer, conflictRemoteIcs: REMOTE });
    });

    it('creates one copy for a double click', async () => {
      const { resolve, copies } = await setup(REMOTE);
      const statuses = (await Promise.all([resolve('keep_both'), resolve('keep_both')])).map(response => response.status);
      expect(statuses).toEqual([200, 400]);
      expect(copies()).toHaveLength(1);
    });

    it('copies a task and refuses to duplicate a meeting', async () => {
      const task = await setup(TASK.replace('SUMMARY:Pack', 'SUMMARY:Pack bags'), TASK);
      expect((await task.resolve('keep_both')).status).toBe(200);
      expect(task.copies()[0]?.rawIcs).toContain('DUE;VALUE=DATE:20260620');

      const invite = (ics: string) => ics.replace('X-CUSTOM:keep',
        'ORGANIZER:mailto:a@example.org\r\nATTENDEE:mailto:b@example.org');
      const meeting = await setup(invite(REMOTE), invite(SERIES));
      expect((await meeting.resolve('keep_both')).status).toBe(400);
      expect(meeting.put).not.toHaveBeenCalled();
      expect(meeting.row()?.syncStatus).toBe('conflict');
    });
  });

  it('hides conflicts from other accounts and refuses to resolve them', async () => {
    const { app, resolve, list, row, put } = await setup(SERIES.replace('SUMMARY:Standup', 'SUMMARY:Private'));
    const other = await connectAndGetCookie(app, 'another-user');
    expect(await list(other.cookie)).toEqual([]);
    for (const resolution of ['keep_local', 'keep_remote', 'keep_both']) {
      expect((await resolve(resolution, other.cookie)).status).toBe(404);
      expect((await resolve(resolution, '')).status).toBe(401);
    }
    expect(put).not.toHaveBeenCalled();
    expect(row()?.syncStatus).toBe('conflict');
  });
});
