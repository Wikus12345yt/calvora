import { expect, it } from 'vitest';
import { z } from 'zod';
import { CalendarDtoSchema, SearchResponseSchema, SyncResultDtoSchema, UndoResultSchema } from '@calvora/shared';
import { createApp } from '../../app.js';
import { CaldavClient } from '../../caldav/client.js';
import { loadEnv } from '../../config/env.js';
import { createDatabase } from '../../db/client.js';

// Only run write tests against the private, disposable Compose fixture.
const serverUrl = 'http://baikal/dav.php/';
const target = process.env.BAIKAL_TEST_URL;
if (target && target !== serverUrl) throw new Error('Use docker-compose.baikal.yml for Digest tests');

it.skipIf(!target)('discovers Baïkal over Digest, writes an event, imports a second edit and deletes it', async () => {
  const credentials = { serverUrl, username: 'testuser', password: 'testpass' };
  const challenge = await fetch(serverUrl, { method: 'PROPFIND', headers: { Depth: '0' }, redirect: 'error' });
  await challenge.body?.cancel();
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get('www-authenticate')).toMatch(/^Digest /i);

  const handle = createDatabase(':memory:');
  const app = createApp({ db: handle.db, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() }) });
  const remote = new CaldavClient(credentials);
  let cookie = '';
  let href: string | undefined;
  const api = (path: string, method = 'GET', body?: object) => app.request(`/api/${path}`, {
    method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  try {
    const connect = (password: string) => api('auth/connect', 'POST', { ...credentials, password, timezone: 'UTC' });
    const denied = await connect('invalid');
    expect(denied.status).toBe(401);
    expect(denied.headers.has('set-cookie')).toBe(false);
    const login = await connect(credentials.password);
    expect(login.status).toBe(200);
    cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const { calendars } = z.object({ calendars: CalendarDtoSchema.array() }).parse(await login.json());
    const calendar = calendars.find(c => c.displayName === 'Calvora Digest');
    expect(calendar).toMatchObject({ supportsVevent: true, supportsVtodo: true, readOnly: false });
    const calendarId = calendar!.id;
    const created = await api('events', 'POST', {
      calendarId, summary: 'Digest original', start: '2026-07-01T10:00:00Z', end: '2026-07-01T11:00:00Z',
    });
    expect(created.status).toBe(201);
    const { event } = z.object({ event: z.object({ uid: z.string().uuid(), etag: z.string().min(1) }) }).parse(await created.json());
    href = `${calendar!.href.replace(/\/$/, '')}/${event.uid}.ics`;
    const initial = await remote.getObject(href);
    expect(initial.rawIcs).toContain('SUMMARY:Digest original');
    expect(initial.etag).toBe(event.etag);
    const edited = await remote.putObject(href, initial.rawIcs.replace('Digest original', 'Digest updated'), { ifMatch: initial.etag });
    expect(edited.etag).toBeTruthy();
    expect(edited.etag).not.toBe(event.etag);
    const sync = await api('sync', 'POST', { calendarId, forceFull: false });
    expect(sync.status).toBe(200);
    expect(SyncResultDtoSchema.parse(await sync.json()).conflictsCount).toBe(0);
    const result = await api('search?q=Digest%20updated');
    expect(SearchResponseSchema.parse(await result.json()).results).toContainEqual(
      expect.objectContaining({ calendarId, summary: 'Digest updated', componentType: 'VEVENT' }),
    );
    const params = new URLSearchParams({ calendarId, etag: edited.etag! });
    const deleted = await api(`events/${event.uid}?${params}`, 'DELETE');
    expect(deleted.status).toBe(200);
    expect((await remote.listObjectEtags(calendar!.href)).map(obj => obj.href)).not.toContain(href);
    const { undoToken } = z.object({ undoToken: z.string() }).parse(await deleted.json());
    const undone = await api('undo', 'POST', { token: undoToken });
    expect(undone.status).toBe(200);
    const restored = await remote.getObject(href);
    expect(restored.rawIcs).toContain('SUMMARY:Digest updated');
    expect(UndoResultSchema.parse(await undone.json()).etag).toBe(restored.etag);
    await remote.deleteObject(href, { ifMatch: restored.etag });
    href = undefined;
    expect((await api('auth/logout', 'POST')).status).toBe(204);
  } finally {
    handle.close();
    if (href) await remote.deleteObject(href);
  }
});
