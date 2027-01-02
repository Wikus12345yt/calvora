import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

test.use(browserOptions);

const dav = 'http://radicale:5232';
const headers = { Authorization: `Basic ${btoa('testuser:testpass')}` };

interface Calendar { id: string; href: string; displayName: string; visible: boolean }

test.describe('conflicts and calendar list', () => {
  let session: BrowserContext;
  test.beforeAll(async ({ browser }) => {
    session = await signIn(browser);
  });
  test.beforeEach(async ({ context }) => {
    await context.addCookies(await session.cookies());
  });
  test.afterAll(async () => {
    if (!session) return;
    try {
      await session.request.post('/api/auth/logout');
    } finally {
      await session.close();
    }
  });

  async function calendars(page: Page): Promise<Calendar[]> {
    return (await (await page.request.get('/api/calendars')).json()).calendars;
  }

  async function devCalendar(page: Page): Promise<Calendar> {
    return (await calendars(page)).find(calendar => calendar.displayName === 'Calvora Dev')!;
  }

  /** Save an event, change or delete it on the server, then lose the race with a local edit. */
  async function createConflict(page: Page, summary: string, deleted = false) {
    const calendar = await devCalendar(page);
    const created = await page.request.post('/api/events', { data: {
      calendarId: calendar.id, summary, location: 'Room 1', timezone: 'Europe/Warsaw',
      start: '2027-03-10T09:00:00.000Z', end: '2027-03-10T10:00:00.000Z',
    } });
    expect(created.status()).toBe(201);
    const { event } = await created.json() as { event: { uid: string; etag: string } };
    const href = `${dav}${calendar.href}${event.uid}.ics`;
    if (deleted) {
      expect((await page.request.delete(href, { headers })).ok()).toBe(true);
    } else {
      const raw = await (await page.request.get(href, { headers })).text();
      const put = await page.request.put(href, {
        headers: { ...headers, 'Content-Type': 'text/calendar' }, data: raw.replace('Room 1', 'Room 2'),
      });
      expect(put.ok()).toBe(true);
    }
    const edit = await page.request.patch(`/api/events/${event.uid}`, {
      data: { calendarId: calendar.id, etag: event.etag, summary: `${summary} mine` },
    });
    expect(edit.status()).toBe(409);
    return { calendar, uid: event.uid, href };
  }

  async function removeEvents(page: Page, calendar: Calendar, summary: string, uid: string) {
    // Delete on the server and refresh, so neither a conflict nor a copy outlives a failed test.
    const { conflicts } = await (await page.request.get('/api/conflicts')).json() as
      { conflicts: Array<{ objectId: string; uid: string }> };
    const open = conflicts.find(conflict => conflict.uid === uid);
    if (open) await page.request.post(`/api/conflicts/${open.objectId}/resolve`, { data: { resolution: 'keep_remote' } });
    const { occurrences } = await (await page.request.get('/api/events', { params: {
      start: '2027-03-10T00:00:00Z', end: '2027-03-11T00:00:00Z', calendarIds: calendar.id,
    } })).json() as { occurrences: Array<{ uid: string; summary: string }> };
    for (const event of occurrences.filter(item => item.summary.startsWith(summary))) {
      await page.request.delete(`/api/events/${event.uid}`, { params: { calendarId: calendar.id } });
    }
  }

  async function openConflict(page: Page, summary: string) {
    await page.goto('/');
    await page.getByRole('button', { name: /^Resolve conflicts/ }).click();
    const dialog = page.getByRole('dialog', { name: /^Sync Conflicts/ });
    return { dialog, card: dialog.getByRole('region', { name: `${summary} mine`, exact: true }) };
  }

  test('marks differences in text and keeps both versions', async ({ page }) => {
    const summary = `Both ${crypto.randomUUID().slice(0, 8)}`;
    const { calendar, uid, href } = await createConflict(page, summary);
    try {
      const { card } = await openConflict(page, summary);
      const local = card.getByRole('group', { name: 'Your Local Version' });
      const remote = card.getByRole('group', { name: 'Remote Server Version' });
      await expect(local).toContainText('Room 1');
      await expect(remote).toContainText('Room 2');
      await expect(remote).toContainText('Mar 10, 2027, 10:00');
      // Title and location differ, the times do not.
      await expect(local.getByText('(different)')).toHaveCount(2);
      await expect(local.locator('pre')).toBeHidden();
      await local.getByText('Inspect raw .ics').click();
      await expect(local.locator('pre')).toContainText('BEGIN:VEVENT');

      await card.getByRole('button', { name: 'Keep Both (Save Mine as a Copy)' }).click();
      await expect(card).toHaveCount(0);
      const onServer = await (await page.request.get(href, { headers })).text();
      expect(onServer).toContain('Room 2');
      const { occurrences } = await (await page.request.get('/api/events', { params: {
        start: '2027-03-10T00:00:00Z', end: '2027-03-11T00:00:00Z', calendarIds: calendar.id,
      } })).json() as { occurrences: Array<{ uid: string; summary: string; location: string }> };
      const saved = occurrences.filter(item => item.summary.startsWith(summary));
      expect(saved.map(item => [item.summary, item.location]).sort()).toEqual([[`${summary} mine`, 'Room 1'], [summary, 'Room 2']]);
      expect(new Set(saved.map(item => item.uid)).size).toBe(2);
    } finally {
      await removeEvents(page, calendar, summary, uid);
    }
  });

  test('recreates an item deleted on the server or accepts the deletion', async ({ page }) => {
    for (const keep of [true, false]) {
      const summary = `Deleted ${crypto.randomUUID().slice(0, 8)}`;
      const { calendar, uid, href } = await createConflict(page, summary, true);
      try {
        const { card } = await openConflict(page, summary);
        await expect(card.getByText('Deleted on the server', { exact: true })).toBeVisible();
        await expect(card.getByRole('button', { name: /^Keep Both/ })).toHaveCount(0);
        await card.getByRole('button', {
          name: keep ? 'Keep Local (Create Again on Server)' : 'Accept Deletion (Delete Local Copy)',
        }).click();
        await expect(card).toHaveCount(0);
        expect((await page.request.get(href, { headers })).status()).toBe(keep ? 200 : 404);
      } finally {
        await removeEvents(page, calendar, summary, uid);
      }
    }
  });

  test('keeps the conflict and explains a failed choice', async ({ page }) => {
    const summary = `Retry ${crypto.randomUUID().slice(0, 8)}`;
    const { calendar, uid } = await createConflict(page, summary);
    try {
      await page.route('**/api/conflicts/*/resolve', route => route.fulfill({
        status: 409, json: { error: { code: 'ETAG_CONFLICT', message: 'Changed' } },
      }));
      const { dialog, card } = await openConflict(page, summary);
      await card.getByRole('button', { name: 'Keep Local (Overwrite Server)' }).click();
      await expect(dialog.getByRole('alert')).toContainText('changed again');
      await expect(card).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    } finally {
      await removeEvents(page, calendar, summary, uid);
    }
  });

  test('stacks the versions on a 360 px phone without horizontal scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const summary = `Phone ${crypto.randomUUID().slice(0, 8)}`;
    const { calendar, uid } = await createConflict(page, summary);
    try {
      const { dialog, card } = await openConflict(page, summary);
      const local = (await card.getByRole('group', { name: 'Your Local Version' }).boundingBox())!;
      const remote = (await card.getByRole('group', { name: 'Remote Server Version' }).boundingBox())!;
      expect(remote.y).toBeGreaterThanOrEqual(local.y + local.height);
      expect(await dialog.evaluate(el => [el, ...el.querySelectorAll('section, [role=group]')]
        .every(item => item.scrollWidth <= item.clientWidth + 1))).toBe(true);
    } finally {
      await removeEvents(page, calendar, summary, uid);
    }
  });

  test('orders calendars by keyboard, shows only one and uses separate defaults', async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 850 });
    const name = `Second ${crypto.randomUUID().slice(0, 8)}`;
    const before = await calendars(page);
    const created = await page.request.post('/api/calendars', { data: { displayName: name } });
    expect(created.status()).toBe(201);
    const { calendar } = await created.json() as { calendar: Calendar };
    try {
      await page.goto('/');
      const sidebar = page.getByRole('complementary', { name: 'Calendar settings' });
      const rows = sidebar.getByRole('listitem');
      const position = async () => (await rows.allInnerTexts()).findIndex(text => text.includes(name));
      await sidebar.getByRole('button', { name: `Options for ${name}` }).click();
      const up = sidebar.getByRole('button', { name: `Move ${name} up` });
      const down = sidebar.getByRole('button', { name: `Move ${name} down` });
      await up.focus();
      const moves = await position();
      for (let i = 0; i < moves; i++) {
        await up.press('Enter');
        await expect.poll(position).toBe(moves - i - 1);
        await expect(up).toBeFocused();
      }
      await expect(up).toHaveAttribute('aria-disabled', 'true');
      await down.focus();
      await down.press('Enter');
      await expect.poll(position).toBe(1);
      await expect(down).toBeFocused();
      await expect(sidebar.getByText(`${name}: position 2 of`)).toBeAttached();
      await page.reload();
      await expect.poll(position).toBe(1);

      await sidebar.getByRole('button', { name: `Options for ${name}` }).click();
      await sidebar.getByRole('button', { name: `Show only ${name}`, exact: true }).click();
      await expect(sidebar.getByLabel('Toggle Calvora Dev')).toHaveAttribute('aria-pressed', 'false');
      await expect(sidebar.getByLabel(`Toggle ${name}`)).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await calendars(page)).filter(item => item.visible).map(item => item.id)).toEqual([calendar.id]);
      await page.reload();
      const back = sidebar.getByRole('button', { name: 'Show previous calendars' });
      await back.click();
      await expect(back).toHaveCount(0);
      const visibility = (items: Calendar[]) => Object.fromEntries(items.map(item => [item.id, item.visible]));
      await expect.poll(async () => visibility(await calendars(page))).toEqual({ ...visibility(before), [calendar.id]: true });

      await sidebar.getByLabel('New events go to').selectOption({ label: name });
      await sidebar.getByLabel('New tasks go to').selectOption({ label: 'Calvora Dev' });
      await page.reload();
      await expect(sidebar.getByLabel('New events go to')).toHaveValue(calendar.id);
      await expect(page.getByRole('combobox', { name: 'Task calendar', exact: true }))
        .toHaveValue((await devCalendar(page)).id);
      await page.keyboard.press('n');
      const event = page.getByRole('dialog', { name: 'Create event' });
      await expect(event.getByRole('combobox', { name: 'Calendar', exact: true })).toHaveValue(calendar.id);
      await event.getByRole('button', { name: 'Cancel' }).click();
    } finally {
      for (const item of before) await page.request.patch(`/api/calendars/${item.id}`, { data: { visible: item.visible } });
      expect((await page.request.delete(`${dav}${calendar.href}`, { headers })).ok()).toBe(true);
      expect((await page.request.post('/api/sync', { data: { forceFull: true } })).status()).toBe(200);
    }
    // The default calendar is gone, so new events fall back to another writable one.
    await page.reload();
    await expect(page.getByLabel('New events go to')).toHaveValue('');
    await page.keyboard.press('n');
    await expect(page.getByRole('dialog', { name: 'Create event' }).getByRole('combobox', { name: 'Calendar', exact: true }))
      .not.toHaveValue('');
  });
});
