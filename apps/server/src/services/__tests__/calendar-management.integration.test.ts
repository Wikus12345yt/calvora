import { expect, it } from 'vitest';
import ICAL from 'ical.js';
import { z } from 'zod';
import { CalendarDtoSchema } from '@calvora/shared';
import { createApp } from '../../app.js';
import { CaldavClient } from '../../caldav/client.js';
import { loadEnv } from '../../config/env.js';
import { createDatabase } from '../../db/client.js';

// Collection writes are restricted to our disposable Docker fixtures.
const fixtures = [
  { name: 'Radicale Basic', url: 'http://radicale:5232/', enabled: process.env.CALDAV_TEST_URL === 'http://radicale:5232/' },
  { name: 'Baïkal Digest', url: 'http://baikal/dav.php/', enabled: process.env.BAIKAL_TEST_URL === 'http://baikal/dav.php/' },
];

const calendarResponse = z.object({ calendar: CalendarDtoSchema });
const calendarList = z.object({ calendars: CalendarDtoSchema.array() });

for (const fixture of fixtures) {
  it.skipIf(!fixture.enabled)(`${fixture.name}: creates and renames a calendar without losing events or local settings`, async () => {
    const credentials = { serverUrl: fixture.url, username: 'testuser', password: 'testpass' };
    const handle = createDatabase(':memory:');
    const app = createApp({ db: handle.db, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() }) });
    const remote = new CaldavClient(credentials);
    const suffix = crypto.randomUUID();
    const originalName = `Łódź & <Work> ${suffix}`;
    const renamed = `Zespół „A” & B ${suffix}`;
    let cookie = '';
    let createdHref: string | undefined;
    const api = (path: string, method = 'GET', body?: object) => app.request(`/api/${path}`, {
      method,
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    try {
      const login = await api('auth/connect', 'POST', { ...credentials, timezone: 'UTC' });
      expect(login.status).toBe(200);
      cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const initial = calendarList.parse(await login.json()).calendars;
      const home = (await remote.discover()).calendarHomeUrl.replace(/\/?$/, '/');
      const response = await api('calendars', 'POST', { displayName: `  ${originalName}  ` });
      expect(response.status).toBe(201);
      const { calendar } = calendarResponse.parse(await response.json());
      expect(calendar.displayName).toBe(originalName);
      expect(calendar.href.startsWith(home)).toBe(true);
      expect(calendar.href.slice(home.length)).toMatch(/^[a-f0-9-]{36}\/$/i);
      expect(initial.some(item => item.href === calendar.href)).toBe(false);
      createdHref = calendar.href;
      expect(calendar).toMatchObject({ visible: true, readOnly: false, supportsVevent: true, supportsVtodo: true });
      expect(await remote.listCalendars(home)).toContainEqual(expect.objectContaining({
        href: calendar.href, displayName: originalName,
      }));

      const event = await api('events', 'POST', {
        calendarId: calendar.id, summary: `Event ${suffix}`,
        start: '2027-03-16T09:00:00Z', end: '2027-03-16T10:00:00Z',
      });
      expect(event.status).toBe(201);
      const { event: saved } = z.object({ event: z.object({
        uid: z.string().uuid(), objectId: z.string().uuid(),
      }) }).parse(await event.json());
      const eventHref = `${calendar.href}${saved.uid}.ics`;
      const before = await remote.getObject(eventHref);
      const path = `calendars/${encodeURIComponent(calendar.id)}`;
      expect((await api(path, 'PATCH', { visible: false, color: '#10b981' })).status).toBe(200);
      const rename = await api(path, 'PATCH', { displayName: renamed });
      expect(rename.status).toBe(200);
      const expected = { id: calendar.id, href: calendar.href, displayName: renamed, visible: false, color: '#10b981' };
      expect(calendarResponse.parse(await rename.json()).calendar).toMatchObject(expected);

      // A fresh client must discover the new name independently of Calvora's SQLite cache.
      const fresh = new CaldavClient(credentials);
      const discovered = await fresh.listCalendars((await fresh.discover()).calendarHomeUrl);
      expect(discovered.filter(item => item.href === calendar.href)).toHaveLength(1);
      expect(discovered).toContainEqual(expect.objectContaining({ href: calendar.href, displayName: renamed }));
      expect(await fresh.getObject(eventHref)).toEqual(before);
      expect((await api('sync', 'POST', { forceFull: true })).status).toBe(200);
      const after = calendarList.parse(await (await api('calendars')).json()).calendars;
      expect(after).toContainEqual(expect.objectContaining(expected));
      // The hidden calendar remains exportable after a real upstream resync.
      // Validate the downloaded data independently of Calvora's projections.
      for (const exportPath of [
        `${path}/export.ics`,
        `${path}/events/${encodeURIComponent(saved.objectId)}/export.ics`,
      ]) {
        const download = await api(exportPath);
        expect(download.status).toBe(200);
        expect(download.headers.get('content-type')).toMatch(/^text\/calendar/i);
        expect(download.headers.get('cache-control')).toContain('no-store');
        expect(download.headers.get('content-disposition')).toContain('attachment');
        const exported = ICAL.Component.fromString(await download.text());
        expect(exported.name).toBe('vcalendar');
        const events = exported.getAllSubcomponents('vevent');
        expect(events).toHaveLength(1);
        expect(events[0]!.getFirstPropertyValue('uid')).toBe(saved.uid);
        expect(events[0]!.getFirstPropertyValue('summary')).toBe(`Event ${suffix}`);
        expect(exported.getAllSubcomponents('vtodo')).toHaveLength(0);
      }
      expect(await fresh.getObject(eventHref)).toEqual(before);
      for (const existing of initial) {
        expect(after).toContainEqual(expect.objectContaining({ id: existing.id, href: existing.href }));
      }
    } finally {
      handle.close();
      // Only remove the uniquely generated collection verified above, never a seeded one.
      if (createdHref) await remote.deleteObject(createdHref);
    }
  });
}
