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
  it.skipIf(!fixture.enabled)(`${fixture.name}: imports events and tasks, preserves series and skips repeated imports`, async () => {
    const credentials = { serverUrl: fixture.url, username: 'testuser', password: 'testpass' };
    const handle = createDatabase(':memory:');
    const app = createApp({ db: handle.db, env: loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() }) });
    const remote = new CaldavClient(credentials);
    const suffix = crypto.randomUUID();
    const eventUid = `series-${suffix}@example.org`;
    const taskUid = `task-${suffix}@example.org`;
    let cookie = '';
    let createdHref: string | undefined;
    const api = (path: string, method = 'GET', body?: object) => app.request(`/api/${path}`, {
      method, headers: { cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calvora//Import integration test//EN',
      'BEGIN:VTIMEZONE', 'TZID:Europe/Warsaw',
      'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
      'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT', 'END:VTIMEZONE',
      'BEGIN:VEVENT', `UID:${eventUid}`, 'DTSTAMP:20280101T100000Z',
      'DTSTART;TZID=Europe/Warsaw:20280325T090000', 'DTEND;TZID=Europe/Warsaw:20280325T100000',
      'SUMMARY:Warsztaty — Łódź', 'RRULE:FREQ=DAILY;COUNT=3', 'X-IMPORT-TEST:keep',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Prepare', 'END:VALARM',
      'END:VEVENT',
      'BEGIN:VEVENT', `UID:${eventUid}`, 'DTSTAMP:20280101T100000Z',
      'RECURRENCE-ID;TZID=Europe/Warsaw:20280326T090000',
      'DTSTART;TZID=Europe/Warsaw:20280326T120000', 'DTEND;TZID=Europe/Warsaw:20280326T130000',
      'SUMMARY:Rescheduled workshop', 'END:VEVENT',
      'BEGIN:VTODO', `UID:${taskUid}`, 'DTSTAMP:20280101T100000Z',
      'SUMMARY:Prepare materials', 'STATUS:NEEDS-ACTION', 'END:VTODO',
      'END:VCALENDAR', '',
    ].join('\r\n');
    try {
      const login = await api('auth/connect', 'POST', { ...credentials, timezone: 'Europe/Warsaw' });
      expect(login.status).toBe(200);
      cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const initial = calendarList.parse(await login.json()).calendars;
      const home = (await remote.discover()).calendarHomeUrl.replace(/\/?$/, '/');
      const created = await api('calendars', 'POST', { displayName: `Import QA ${suffix}` });
      expect(created.status).toBe(201);
      const { calendar } = calendarResponse.parse(await created.json());
      expect(calendar.href.startsWith(home)).toBe(true);
      expect(calendar.href.slice(home.length)).toMatch(/^[a-f0-9-]{36}\/$/i);
      expect(initial.some(item => item.href === calendar.href)).toBe(false);
      createdHref = calendar.href;
      const path = `calendars/${encodeURIComponent(calendar.id)}`;
      const previewSchema = z.object({ previewToken: z.string().min(1), items: z.array(z.object({
        uid: z.string(), status: z.string(), overrides: z.number(),
      })) });
      const preview = await api(`${path}/import/preview`, 'POST', { ics });
      expect(preview.status).toBe(200);
      expect(preview.headers.get('cache-control')).toContain('no-store');
      const proposed = previewSchema.parse(await preview.json());
      expect(proposed.items).toEqual([
        { uid: eventUid, status: 'ready', overrides: 1 },
        { uid: taskUid, status: 'ready', overrides: 0 },
      ]);
      expect(await remote.listObjectEtags(calendar.href)).toHaveLength(0);
      const confirmed = await api(`${path}/import`, 'POST', { ics, previewToken: proposed.previewToken });
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ items: [
        { uid: eventUid, status: 'imported', overrides: 1 },
        { uid: taskUid, status: 'imported', overrides: 0 },
      ] });

      // Read directly from a fresh DAV client, independently of Calvora's SQLite projections.
      const fresh = new CaldavClient(credentials);
      const refs = await fresh.listObjectEtags(calendar.href);
      expect(refs).toHaveLength(2);
      const objects = await Promise.all(refs.map(async ref => {
        expect(ref.href.startsWith(calendar.href)).toBe(true);
        expect(ref.href.slice(calendar.href.length)).toMatch(/^[a-f0-9-]{36}\.ics$/i);
        expect(ref.etag).toBeTruthy();
        const saved = await fresh.getObject(ref.href);
        return ICAL.Component.fromString(saved.rawIcs);
      }));
      const series = objects.find(obj => obj.getFirstSubcomponent('vevent'))!;
      const task = objects.find(obj => obj.getFirstSubcomponent('vtodo'))!;
      expect(series.getAllSubcomponents('vevent')).toHaveLength(2);
      expect(series.getFirstSubcomponent('vtimezone')?.getFirstPropertyValue('tzid')).toBe('Europe/Warsaw');
      const master = series.getAllSubcomponents('vevent').find(event => !event.getFirstProperty('recurrence-id'))!;
      expect(master.getFirstPropertyValue('uid')).toBe(eventUid);
      expect(master.getFirstPropertyValue('summary')).toBe('Warsztaty — Łódź');
      expect(master.getFirstPropertyValue('x-import-test')).toBe('keep');
      expect(master.getFirstSubcomponent('valarm')?.getFirstPropertyValue('action')).toBe('DISPLAY');
      expect(series.getAllSubcomponents('vevent').filter(event => event.getFirstProperty('recurrence-id'))).toHaveLength(1);
      expect(task.getFirstSubcomponent('vtodo')?.getFirstPropertyValue('uid')).toBe(taskUid);
      expect((await api('sync', 'POST', { calendarId: calendar.id, forceFull: true })).status).toBe(200);
      const download = await api(`${path}/export.ics`);
      expect(download.status).toBe(200);
      const exported = ICAL.Component.fromString(await download.text());
      expect(exported.getAllSubcomponents('vevent')).toHaveLength(2);
      expect(exported.getAllSubcomponents('vtodo')).toHaveLength(1);
      expect(exported.getAllSubcomponents('vtimezone')).toHaveLength(1);
      const repeated = await api(`${path}/import/preview`, 'POST', { ics });
      expect(repeated.status).toBe(200);
      const second = previewSchema.parse(await repeated.json());
      expect(second.items.map(item => item.status)).toEqual(['duplicate', 'duplicate']);
      const skipped = await api(`${path}/import`, 'POST', { ics, previewToken: second.previewToken });
      expect(skipped.status).toBe(200);
      expect(await skipped.json()).toMatchObject({ items: [{ status: 'duplicate' }, { status: 'duplicate' }] });
      const after = await fresh.listObjectEtags(calendar.href);
      expect(after).toHaveLength(2);
      expect(after).toEqual(expect.arrayContaining(refs));
    } finally {
      handle.close();
      if (createdHref) await remote.deleteObject(createdHref);
    }
  });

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
