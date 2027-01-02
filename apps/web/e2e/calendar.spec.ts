import { test, expect, type Page } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:5173', timezoneId: 'Europe/Warsaw' });

async function connect(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('CalDAV Server URL')).toHaveValue('http://radicale:5232/');
  await page.getByLabel('Username').fill('testuser');
  await page.getByLabel('Password').fill('testpass');
  await page.getByLabel('Display Timezone').selectOption('Europe/Warsaw');
  await page.getByRole('button', { name: 'Connect CalDAV Account' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
}

async function login(page: Page) {
  await connect(page);
  await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
  await expect(page.getByLabel('Timezone', { exact: true })).toHaveValue('Europe/Warsaw');
}

// Wait for the write itself: optimistic DOM changes alone are not proof of persistence.
async function write(page: Page, method: string, path: string, click: () => Promise<void>) {
  const response = page.waitForResponse(r => r.request().method() === method &&
    new URL(r.url()).pathname.startsWith(`/api/${path}`));
  await click();
  expect((await response).status()).toBe(method === 'POST' ? 201 : 200);
}

test('connects, switches views by keyboard and signs out', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  const columns = page.locator('[data-grid-date]');
  await expect(columns).toHaveCount(7);
  const grid = page.locator('[data-time-grid]');
  expect(await grid.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const views = page.getByRole('group', { name: 'Calendar view' });
  await expect(views.getByRole('button', { name: 'Week', pressed: true })).toBeVisible();
  for (const [key, name] of [['d', 'Day'], ['m', 'Month'], ['w', 'Week']] as const) {
    await write(page, 'PATCH', 'auth/preferences', () => page.keyboard.press(key));
    await expect(views.getByRole('button', { name, pressed: true })).toBeVisible();
  }
  await page.getByTitle('Disconnect (testuser)').click();
  await expect(page.getByLabel('Username')).toBeVisible();
  expect((await page.request.get('/api/auth/session')).status()).toBe(401);
});

test('creates, reloads, edits and deletes an event and manages a task', async ({ page }) => {
  const id = crypto.randomUUID().slice(0, 8);
  const event = `Meeting ${id}`;
  const task = `Task ${id}`;
  await login(page);
  await page.keyboard.press('n');
  const modal = page.getByRole('dialog');
  await modal.getByPlaceholder('Add title').fill(event);
  await write(page, 'POST', 'events', () => modal.getByRole('button', { name: 'Create Event' }).click());
  await expect(modal).toBeHidden();
  await page.getByPlaceholder('Add a task...').fill(task);
  await write(page, 'POST', 'todos', () => page.getByRole('button', { name: 'Add task' }).click());

  await page.reload();
  const row = page.getByRole('group', { name: task });
  await expect(row).toBeVisible();
  await page.getByText(event, { exact: true }).click();
  await modal.getByPlaceholder('Add title').fill(`${event} edited`);
  await write(page, 'PATCH', 'events/', () => modal.getByRole('button', { name: 'Save Changes' }).click());
  await expect(modal).toBeHidden();
  await page.getByText(`${event} edited`, { exact: true }).click();
  await write(page, 'DELETE', 'events/', () => modal.getByRole('button', { name: 'Delete' }).click());
  await write(page, 'PATCH', 'todos/', () => row.getByLabel('Mark task complete').click());
  await expect(row).toBeHidden();
  await page.getByRole('button', { name: 'completed', exact: true }).click();
  await write(page, 'DELETE', 'todos/', () => row.getByLabel('Delete task').click());
  await page.reload();
  await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
  await expect(page.getByText(`${event} edited`, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'completed', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByTitle('Disconnect (testuser)').click();
  await expect(page.getByLabel('Username')).toBeVisible();
});

test('keeps unsaved event fields when background sync refreshes the calendars', async ({ page }) => {
  await page.clock.install();
  await login(page);
  await page.keyboard.press('n');
  const dialog = page.getByRole('dialog');
  const title = dialog.getByPlaceholder('Add title');
  await title.fill('Still editing');
  const sync = page.waitForResponse(r => r.url().endsWith('/api/sync') && r.request().method() === 'POST');
  const calendars = page.waitForResponse(r => r.url().endsWith('/api/calendars') && r.request().method() === 'GET');
  await page.clock.fastForward(121_000);
  expect((await sync).status()).toBe(200);
  expect((await calendars).status()).toBe(200);
  // Wait for React to consume the updated calendar metadata before checking the form.
  await expect(page.getByRole('button', { name: 'Sync calendars' })).toBeEnabled();
  await expect(title).toHaveValue('Still editing');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.request.post('/api/auth/logout');
});

test('does not reopen the previous session’s editor after a background sign-out', async ({ page }) => {
  await page.clock.install();
  await login(page);
  await page.keyboard.press('n');
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('Add title').fill('Private draft');
  // Signing out in another tab invalidates the shared cookie without notifying this page.
  expect((await page.request.post('/api/auth/logout')).status()).toBe(204);
  await page.clock.fastForward(121_000);
  await expect(page.getByLabel('Username')).toBeVisible();
  // Reconnect without reloading: a page reload would mask any stale component state.
  await page.getByLabel('Username').fill('testuser');
  await page.getByLabel('Password').fill('testpass');
  await page.getByRole('button', { name: 'Connect CalDAV Account' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.request.post('/api/auth/logout');
});

test('search opens an event outside the current week and focuses a completed task on mobile', async ({ page }) => {
  await page.clock.install();
  const term = `Łódź ${crypto.randomUUID().slice(0, 8)}`;
  const task = `Pack for ${term}`;
  const connected = page.waitForResponse(r => r.url().endsWith('/api/auth/connect'));
  await login(page);
  const { calendars } = await (await connected).json() as {
    calendars: Array<{ id: string; displayName: string }>;
  };
  const calendarId = calendars.find(c => c.displayName === 'Calvora Dev')!.id;
  const start = Date.now() + 90 * 86_400_000;
  const created = await page.request.post('/api/events', { data: {
    calendarId, summary: term, timezone: 'Europe/Warsaw',
    start: new Date(start).toISOString(), end: new Date(start + 3_600_000).toISOString(),
  } });
  expect(created.status()).toBe(201);
  const { event } = await created.json();
  const removeEvent = () => page.request.delete(`/api/events/${encodeURIComponent(event.uid)}`, {
    params: { calendarId, etag: event.etag },
  });
  let eventRemoved = false;
  try {
    const addTask = page.getByPlaceholder('Add a task...');
    await addTask.press('/');
    await expect(addTask).toHaveValue('/');
    await addTask.fill(task);
    await write(page, 'POST', 'todos', () => page.getByRole('button', { name: 'Add task' }).click());
    const row = page.getByRole('group', { name: task });
    await write(page, 'PATCH', 'todos/', () => row.getByLabel('Mark task complete').click());
    await expect(row).toBeHidden();
    await expect(page.getByRole('main').getByText(term, { exact: true })).toHaveCount(0);

    const button = page.getByRole('button', { name: 'Search events and tasks' });
    const search = page.getByRole('dialog', { name: 'Search events and tasks' });
    const input = search.getByRole('combobox', { name: 'Search events and tasks' });
    await button.focus();
    await page.keyboard.press('Control+k');
    await expect(input).toBeFocused();
    await input.fill('Ł');
    await expect(search.getByRole('status')).toContainText('at least two');
    await input.press('Escape');
    await expect(search).toBeHidden();
    await page.keyboard.press('/');
    await input.fill(term.toUpperCase());
    await expect(search.getByRole('option')).toHaveCount(2);
    const selected = search.getByRole('option', { selected: true });
    await expect(selected).toContainText('Event');
    await input.press('ArrowDown');
    await expect(selected).toContainText(task);
    await input.press('ArrowUp');
    await input.press('Enter');
    const editor = page.getByRole('dialog');
    await expect(editor.getByPlaceholder('Add title')).toHaveValue(term);
    await editor.getByRole('button', { name: 'Cancel' }).click();

    await page.setViewportSize({ width: 360, height: 740 });
    await button.click();
    await input.fill(term);
    await expect(search.getByRole('option')).toHaveCount(2);
    await input.press('ArrowDown');
    await expect(selected).toContainText(task);

    // A write outside the UI should update an open search on the next sync.
    const removed = await removeEvent();
    expect(removed.status()).toBe(200);
    eventRemoved = true;
    await page.clock.fastForward(121_000);
    await expect(search.getByRole('option')).toHaveCount(1);
    await expect(selected).toContainText(task);
    await search.getByRole('option', { name: task }).click();
    await expect(page.getByRole('dialog', { name: 'Tasks' })).toBeVisible();
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
    await write(page, 'DELETE', 'todos/', () => row.getByLabel('Delete task').click());
  } finally {
    if (!eventRemoved) expect((await removeEvent()).status()).toBe(200);
    await page.request.post('/api/auth/logout');
  }
});

test('schedules a task, cancels a drag, moves across days and resizes the saved event', async ({ page }) => {
  const task = `Focus ${crypto.randomUUID().slice(0, 8)}`;
  await login(page);
  await page.getByPlaceholder('Add a task...').fill(task);
  await write(page, 'POST', 'todos', () => page.getByRole('button', { name: 'Add task' }).click());
  const row = page.getByRole('group', { name: task });
  await expect(row).toHaveAttribute('draggable', 'true');
  const columns = page.locator('[data-grid-date]');
  const first = columns.nth(1);
  const second = columns.nth(2);
  const event = page.locator('main [data-event-id]').filter({ hasText: task });
  const grid = await first.boundingBox();
  if (!grid) throw new Error('Missing time grid');
  const hour = grid.height / 24;
  const linked = page.waitForResponse(r => r.url().endsWith('/time-block'));
  await row.dragTo(first, { targetPosition: { x: 25, y: hour * 10.25 } });
  const response = await linked;
  expect(response.status()).toBe(201);
  const { occurrence, todo } = await response.json();
  expect(occurrence.linkedTodoUid).toBe(todo.uid);
  expect(occurrence.endUtcMs - occurrence.startUtcMs).toBe(30 * 60_000);
  await expect(event).toHaveAttribute('data-sync-status', 'synced');
  await expect(event).toHaveAttribute('title', /10:15 - 10:45/);

  const drag = async (resize: boolean, dx: number, dy: number) => {
    const source = resize ? event.locator('[data-resize]') : event;
    const rect = await source.boundingBox();
    if (!rect) throw new Error('Missing drag handle');
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
  };
  await drag(false, 0, hour);
  await expect(page.getByRole('status')).toContainText('11:15');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(event).toHaveAttribute('title', /10:15 - 10:45/);

  await drag(false, grid.width, hour);
  await expect(second.getByRole('status')).toContainText('11:15');
  await write(page, 'PATCH', 'events/', () => page.mouse.up());
  await expect(second.getByText(task, { exact: true })).toBeVisible();
  await expect(event).toHaveAttribute('data-sync-status', 'synced');
  await expect(event).toHaveAttribute('title', /11:15 - 11:45/);
  await drag(true, 0, hour / 2);
  await expect(second.getByRole('status')).toContainText('12:15');
  await write(page, 'PATCH', 'events/', () => page.mouse.up());
  await expect(event).toHaveAttribute('data-sync-status', 'synced');
  await page.reload();
  await expect(second.getByText(task, { exact: true })).toBeVisible();
  await expect(event).toHaveAttribute('title', /11:15 - 12:15/);
  await event.click();
  await write(page, 'DELETE', 'events/', () => page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click());
  await write(page, 'DELETE', 'todos/', () => row.getByLabel('Delete task').click());
  await expect(event).toHaveCount(0);
  await page.getByTitle('Disconnect (testuser)').click();
  await expect(page.getByLabel('Username')).toBeVisible();
});


test.describe('compact layout', () => {
  test.use({ hasTouch: true, isMobile: true, colorScheme: 'light' });

  test('keeps timed events readable and selectable on a narrow phone', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.clock.setFixedTime(new Date('2026-10-14T10:00:00+02:00'));
    const connected = page.waitForResponse(r => r.url().endsWith('/api/auth/connect'));
    await connect(page);
    const { calendars } = await (await connected).json() as {
      calendars: Array<{ id: string; displayName: string; visible: boolean }>;
    };
    const calendar = calendars.find(c => c.displayName === 'Calvora Dev' && c.visible);
    if (!calendar) throw new Error('Missing visible development calendar');

    const summary = `Review ${crypto.randomUUID().slice(0, 5)}`;
    const created = await page.request.post('/api/events', {
      data: {
        calendarId: calendar.id, summary, timezone: 'Europe/Warsaw',
        start: '2026-10-14T08:00:00.000Z', end: '2026-10-14T09:30:00.000Z',
      },
    });
    expect(created.status()).toBe(201);
    const { event } = await created.json();
    try {
      await page.reload();
      const title = page.getByRole('main').getByText(summary, { exact: true });
      await expect(title).toBeVisible();
      await title.scrollIntoViewIfNeeded();
      await expect(title).toBeInViewport();
      expect.soft(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
        'A short event title should fit its week column').toBe(true);

      const month = page.getByRole('group', { name: 'Calendar view' })
        .getByRole('button', { name: 'Month' });
      await write(page, 'PATCH', 'auth/preferences', () => month.tap());
      await expect(page.locator('[data-grid-date]')).toHaveCount(0);
      await expect(title).toBeVisible();
      await expect(title).toBeInViewport();
      await title.tap();
      const editor = page.getByRole('dialog');
      await expect(editor.getByPlaceholder('Add title')).toHaveValue(summary);
      await editor.getByRole('button', { name: 'Cancel' }).tap();
      await expect(editor).toBeHidden();
    } finally {
      const removed = await page.request.delete(`/api/events/${encodeURIComponent(event.uid)}`, {
        params: { calendarId: calendar.id, etag: event.etag },
      });
      expect(removed.status()).toBe(200);
      await page.request.post('/api/auth/logout');
    }
  });

  for (const viewport of [{ width: 360, height: 740 }, { width: 820, height: 1024 }]) {
    test('theme, navigation and drawers at ' + viewport.width + 'px', async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      await page.getByRole('button', { name: 'Switch to dark mode' }).tap();
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
      await connect(page);
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
      await expect(page.getByLabel('Toggle Calvora Dev')).toBeHidden();
      await page.getByRole('button', { name: 'Open calendars' }).tap();
      const calendars = page.getByRole('dialog', { name: 'Calendars' });
      await expect(calendars.getByLabel('Toggle Calvora Dev')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(calendars).toBeHidden();
      await page.getByRole('button', { name: 'Show tasks sidebar' }).tap();
      const tasks = page.getByRole('dialog', { name: 'Tasks' });
      await expect(tasks.getByPlaceholder('Add a task...')).toBeVisible();
      await tasks.getByRole('button', { name: 'Close tasks' }).tap();
      await expect(tasks).toBeHidden();

      const views = page.getByRole('group', { name: 'Calendar view' });
      for (const view of ['Day', 'Month', 'Week']) {
        await write(page, 'PATCH', 'auth/preferences', () => views.getByRole('button', { name: view }).tap());
        await expect(views.getByRole('button', { name: view, pressed: true })).toBeVisible();
        const overflow = await page.locator('header, main, body').evaluateAll(elements =>
          elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.tagName));
        expect(overflow).toEqual([]);
      }

      await page.getByRole('button', { name: 'New event', exact: true }).tap();
      const modal = page.getByRole('dialog', { name: 'Create event' });
      await expect(modal.getByPlaceholder('Add title')).toBeVisible();
      expect(await modal.locator('form').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await modal.getByRole('button', { name: 'Cancel' }).tap();
      await expect(modal).toBeHidden();
      await page.getByRole('button', { name: 'Switch to light mode' }).tap();
      await page.reload();
      await expect(page.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
      await page.getByRole('button', { name: 'Disconnect' }).tap();
      await expect(page.getByLabel('Username')).toBeVisible();
    });
  }
});
