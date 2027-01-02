import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CalendarDtoSchema, EventOccurrenceDtoSchema, SyncResultDtoSchema, TodoDtoSchema } from '@calvora/shared';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { createDatabase, type DatabaseHandle } from '../../db/client.js';

// Only the local, disposable dev stack is a valid target for these write tests.
const serverUrl = process.env.CALDAV_TEST_URL ?? 'http://127.0.0.1:5232/';
if (!['http://radicale:5232/', 'http://127.0.0.1:5232/', 'http://localhost:5232/'].includes(serverUrl)) {
  throw new Error('Use the Radicale instance from docker-compose.dev.yml');
}
const username = process.env.CALDAV_TEST_USER ?? 'testuser';
const password = process.env.CALDAV_TEST_PASSWORD ?? 'testpass';
const credentials = { serverUrl, username, password, timezone: 'UTC' };
const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
const calendarPath = `/${encodeURIComponent(username)}/calendar/`;

// Bypass the Calvora client to simulate a second editor and verify the actual .ics files.
function dav(uid: string, method = 'GET', body?: string, etag?: string) {
  return fetch(new URL(`${calendarPath}${encodeURIComponent(uid)}.ics`, serverUrl), {
    method, body, redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: {
      authorization,
      ...(etag && { 'If-Match': etag }),
      ...(body && { 'Content-Type': 'text/calendar; charset=utf-8' }),
    },
  });
}

describe('Hono + SQLite + live Radicale', () => {
  let handle: DatabaseHandle;
  let app: ReturnType<typeof createApp>;
  let cookie: string;
  const created = new Set<string>();

  beforeEach(() => {
    handle = createDatabase(':memory:');
    app = createApp({ db: handle.db, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() }) });
    cookie = '';
  });

  afterEach(async () => {
    handle.close();
    for (const uid of created) {
      const response = await dav(uid, 'DELETE');
      expect([200, 204, 404]).toContain(response.status);
      created.delete(uid);
    }
  });

  function api(path: string, method = 'GET', body?: object) {
    return app.request(`/api/${path}`, {
      method,
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  }

  async function connect() {
    const response = await api('auth/connect', 'POST', credentials);
    expect(response.status).toBe(200);
    const session = response.headers.get('set-cookie') ?? '';
    expect(session).toContain('HttpOnly');
    cookie = session.split(';')[0]!;
    const { calendars } = z.object({ calendars: CalendarDtoSchema.array() }).parse(await response.json());
    const cal = calendars.find(c => c.href === calendarPath);
    expect(cal).toMatchObject({ supportsVevent: true, supportsVtodo: true, readOnly: false });
    return cal!.id;
  }

  it('rejects invalid credentials, discovers the seeded calendar and invalidates logout cookies', async () => {
    const denied = await api('auth/connect', 'POST', { ...credentials, password: 'invalid' });
    expect(denied.status).toBe(401);
    expect(denied.headers.has('set-cookie')).toBe(false);
    await connect();
    expect((await api('auth/session')).status).toBe(200);
    expect((await api('auth/logout', 'POST')).status).toBe(204);
    expect((await api('auth/session')).status).toBe(401);
  });

  it('writes and removes a VTODO on the server, not just in the cache', async () => {
    const calendarId = await connect();
    const response = await api('todos', 'POST', { calendarId, summary: 'Integration task' });
    expect(response.status).toBe(201);
    const { todo } = z.object({ todo: TodoDtoSchema }).parse(await response.json());
    created.add(todo.uid);
    const raw = await dav(todo.uid);
    expect(raw.status).toBe(200);
    expect(await raw.text()).toContain('BEGIN:VTODO');
    const query = new URLSearchParams({ calendarId, etag: z.string().min(1).parse(todo.etag) });
    expect((await api(`todos/${todo.uid}?${query}`, 'DELETE')).status).toBe(200);
    expect((await dav(todo.uid)).status).toBe(404);
    created.delete(todo.uid);
  });

  it('restores a deleted occurrence and a deleted series, but never over a newer remote version', async () => {
    const calendarId = await connect();
    const response = await api('events', 'POST', { calendarId, summary: 'Undo series', rrule: 'FREQ=DAILY;COUNT=3',
      start: '2026-07-01T10:00:00Z', end: '2026-07-01T11:00:00Z' });
    const { event: { uid } } = z.object({ event: z.object({ uid: z.string() }) }).parse(await response.json());
    created.add(uid);
    const original = await (await dav(uid)).text();
    async function remove(params: Record<string, string>) {
      const deleted = await api(`events/${uid}?${new URLSearchParams({ calendarId, ...params })}`, 'DELETE');
      expect(deleted.status).toBe(200);
      return z.object({ undoToken: z.string() }).parse(await deleted.json()).undoToken;
    }
    const occurrence = { scope: 'this', recurrenceId: '2026-07-02T10:00:00.000Z' };

    let token = await remove(occurrence);
    expect(await (await dav(uid)).text()).toContain('EXDATE');
    expect((await api('undo', 'POST', { token })).status).toBe(200);
    expect(await (await dav(uid)).text()).toBe(original);

    token = await remove({});
    expect((await dav(uid)).status).toBe(404);
    expect((await api('undo', 'POST', { token })).status).toBe(200);
    expect(await (await dav(uid)).text()).toBe(original);

    token = await remove(occurrence);
    const current = await dav(uid);
    const edited = (await current.text()).replace('SUMMARY:Undo series', 'SUMMARY:Newer');
    expect((await dav(uid, 'PUT', edited, current.headers.get('etag')!)).ok).toBe(true);
    expect((await api('undo', 'POST', { token })).status).toBe(409);
    expect(await (await dav(uid)).text()).toContain('SUMMARY:Newer');
  });

  it('imports external edits, protects a conflicting draft on refresh, and syncs remote deletion', async () => {
    const calendarId = await connect();
    const response = await api('events', 'POST', {
      calendarId, summary: 'Original', start: '2026-07-01T10:00:00Z', end: '2026-07-01T11:00:00Z',
    });
    expect(response.status).toBe(201);
    const { event } = z.object({
      event: z.object({ uid: z.string().uuid(), objectId: z.string().uuid(), etag: z.string().min(1) }),
    }).parse(await response.json());
    const { uid, objectId } = event;
    created.add(uid);

    async function sync(forceFull = false) {
      const result = await api('sync', 'POST', { calendarId, forceFull });
      expect(result.status).toBe(200);
      return SyncResultDtoSchema.parse(await result.json());
    }
    async function readCache() {
      const result = await api('events?start=2026-07-01T00:00:00Z&end=2026-07-02T00:00:00Z');
      expect(result.status).toBe(200);
      const { occurrences } = z.object({ occurrences: EventOccurrenceDtoSchema.array() }).parse(await result.json());
      return occurrences.find(item => item.uid === uid);
    }
    async function editRemotely(from: string, to: string) {
      const file = await dav(uid);
      expect(file.status).toBe(200);
      const raw = await file.text();
      expect(raw).toContain('BEGIN:VEVENT');
      expect(raw).toContain(`SUMMARY:${from}`);
      const etag = file.headers.get('etag');
      expect(etag).toBeTruthy();
      const put = await dav(uid, 'PUT', raw.replace(`SUMMARY:${from}`, `SUMMARY:${to}`), etag!);
      expect(put.ok).toBe(true);
    }

    await editRemotely('Original', 'Remote');
    expect((await sync()).updatedObjects).toBe(1);
    const cached = await readCache();
    expect(cached?.summary).toBe('Remote');
    const etag = z.string().min(1).parse(cached?.etag);
    expect(etag).not.toEqual(event.etag);
    expect(await sync()).toMatchObject({ updatedObjects: 0, deletedObjects: 0 });

    await editRemotely('Remote', 'Latest');
    const conflict = await api(`events/${uid}`, 'PATCH', { calendarId, etag, summary: 'Draft' });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: 'ETAG_CONFLICT' } });
    expect(await (await dav(uid)).text()).toContain('SUMMARY:Latest');
    expect((await sync(true)).conflictsCount).toBe(1);
    expect(await (await api('conflicts')).json()).toMatchObject({
      conflicts: [{ objectId, localSummary: 'Draft', remoteSummary: 'Latest' }],
    });
    const resolved = await api(`conflicts/${objectId}/resolve`, 'POST', { resolution: 'keep_remote' });
    expect(resolved.status).toBe(200);
    expect((await readCache())?.summary).toBe('Latest');
    expect((await dav(uid, 'DELETE')).ok).toBe(true);
    created.delete(uid);
    expect((await sync()).deletedObjects).toBe(1);
    expect(await readCache()).toBeUndefined();
  });

  it('keeps both versions of a series, recreates a deleted item and accepts a deletion', async () => {
    const calendarId = await connect();
    const response = await api('events', 'POST', {
      calendarId, summary: 'Original', start: '2026-07-01T10:00:00Z', end: '2026-07-01T11:00:00Z', rrule: 'FREQ=DAILY;COUNT=3',
    });
    expect(response.status).toBe(201);
    const { event: { uid, objectId, etag } } = z.object({
      event: z.object({ uid: z.string(), objectId: z.string(), etag: z.string() }),
    }).parse(await response.json());
    created.add(uid);
    const resolve = (resolution: string) => api(`conflicts/${objectId}/resolve`, 'POST', { resolution });
    const conflicts = async () => (await (await api('conflicts')).json() as { conflicts: unknown[] }).conflicts;
    const file = await dav(uid);
    const original = await file.text();
    expect((await dav(uid, 'PUT', original.replace('SUMMARY:Original', 'SUMMARY:Remote'), file.headers.get('etag')!)).ok).toBe(true);
    expect((await api(`events/${uid}`, 'PATCH', { calendarId, etag, summary: 'Draft' })).status).toBe(409);
    expect(await conflicts()).toMatchObject([{ remoteState: 'present', differences: ['summary'], hiddenDifferences: false }]);
    const both = await resolve('keep_both');
    expect(both.status).toBe(200);
    const { copy } = z.object({ copy: z.object({ uid: z.string() }) }).parse(await both.json());
    created.add(copy.uid);
    expect(await (await dav(uid)).text()).toContain('SUMMARY:Remote');
    expect(await (await dav(copy.uid)).text()).toContain('SUMMARY:Draft');

    for (const resolution of ['keep_local', 'keep_remote']) {
      const query = 'events?start=2026-07-01T00:00:00Z&end=2026-07-02T00:00:00Z';
      const { occurrences } = await (await api(query)).json() as { occurrences: Array<{ uid: string; etag: string }> };
      const known = occurrences.find(item => item.uid === uid)!.etag;
      expect((await dav(uid, 'DELETE')).ok).toBe(true);
      expect((await api(`events/${uid}`, 'PATCH', { calendarId, etag: known, summary: 'Again' })).status).toBe(409);
      expect(await conflicts()).toMatchObject([{ remoteState: 'deleted', remoteIcs: null }]);
      expect((await resolve(resolution)).status).toBe(200);
      expect((await dav(uid)).status).toBe(resolution === 'keep_local' ? 200 : 404);
      expect(await conflicts()).toEqual([]);
    }
    created.delete(uid);
  });
});
