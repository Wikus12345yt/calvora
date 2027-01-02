import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const browserOptions = { baseURL: 'http://127.0.0.1:5173', timezoneId: 'Europe/Warsaw' };
test.use(browserOptions);

// The suite can reach the server's login limit, so honor Retry-After once.
async function submitLogin(page: Page) {
  const submit = async () => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/auth/connect'));
    await page.getByRole('button', { name: 'Connect CalDAV Account' }).click();
    return response;
  };
  let response = await submit();
  if (response.status() === 429) {
    test.setTimeout(120_000);
    await new Promise(resolve => setTimeout(resolve, (Number(response.headers()['retry-after']) + 1) * 1000));
    response = await submit();
  }
  expect(response.status()).toBe(200);
  return response;
}

async function connect(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('CalDAV Server URL')).toHaveValue('http://radicale:5232/');
  await page.getByLabel('Username').fill('testuser');
  await page.getByLabel('Password').fill('testpass');
  await page.getByLabel('Display Timezone').selectOption('Europe/Warsaw');
  const response = await submitLogin(page);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  return response;
}

async function login(page: Page) {
  const response = await connect(page);
  await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
  await expect(page.getByLabel('Timezone', { exact: true })).toHaveValue('Europe/Warsaw');
  return response;
}

// Wait for the write itself: optimistic DOM changes alone are not proof of persistence.
async function write(page: Page, method: string, path: string, click: () => Promise<void>) {
  const response = page.waitForResponse(r => r.request().method() === method &&
    new URL(r.url()).pathname.startsWith(`/api/${path}`));
  await click();
  expect((await response).status()).toBe(method === 'POST' ? 201 : 200);
}

async function downloadIcs(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/export.ics'))
      .then(response => expect(response.status()).toBe(200)),
    click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.ics$/i);
  const stream = await file.createReadStream();
  const decoder = new TextDecoder();
  let data = '';
  for await (const chunk of stream) data += decoder.decode(chunk, { stream: true });
  expect(await file.failure()).toBeNull();
  return data + decoder.decode();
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
  // Other writable calendars can be present. Write both objects to the collection we export.
  const calendar = modal.getByRole('combobox', { name: 'Calendar', exact: true });
  await calendar.selectOption({ label: 'Calvora Dev' });
  const calendarId = await calendar.inputValue();
  expect(calendarId).not.toBe('');
  await modal.getByPlaceholder('Add title').fill(event);
  await write(page, 'POST', 'events', () => modal.getByRole('button', { name: 'Create Event' }).click());
  await expect(modal).toBeHidden();
  const taskCalendar = page.getByRole('combobox', { name: 'Task calendar', exact: true });
  if (await taskCalendar.count()) await taskCalendar.selectOption(calendarId);
  await page.getByPlaceholder('Add a task...').fill(task);
  await write(page, 'POST', 'todos', () => page.getByRole('button', { name: 'Add task' }).click());

  await page.reload();
  const row = page.getByRole('group', { name: task });
  await expect(row).toBeVisible();
  const calendarIcs = await downloadIcs(page, () =>
    page.getByRole('button', { name: 'Export Calvora Dev as .ics', exact: true }).click());
  expect(calendarIcs).toContain(`SUMMARY:${event}`);
  expect(calendarIcs).toContain(`SUMMARY:${task}`);
  expect(calendarIcs.match(/^BEGIN:VCALENDAR$/gm)).toHaveLength(1);
  await page.getByText(event, { exact: true }).click();
  await modal.getByPlaceholder('Add title').fill(`${event} edited`);
  const eventIcs = await downloadIcs(page, () =>
    modal.getByRole('button', { name: 'Export event as .ics', exact: true }).click());
  expect(eventIcs).toContain(`SUMMARY:${event}`);
  expect(eventIcs).not.toContain(`${event} edited`);
  expect(eventIcs).not.toContain('BEGIN:VTODO');
  await expect(modal.getByPlaceholder('Add title')).toHaveValue(`${event} edited`);
  await write(page, 'PATCH', 'events/', () => modal.getByRole('button', { name: 'Save Changes' }).click());
  await expect(modal).toBeHidden();
  await page.getByText(`${event} edited`, { exact: true }).click();
  await write(page, 'DELETE', 'events/', () => modal.getByRole('button', { name: 'Delete' }).click());
  await write(page, 'PATCH', 'todos/', () => row.getByLabel('Mark task complete').click());
  await expect(row).toBeHidden();
  await page.getByRole('button', { name: 'Completed', exact: true }).click();
  await write(page, 'DELETE', 'todos/', () => row.getByLabel('Delete task').click());
  await page.reload();
  await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
  await expect(page.getByText(`${event} edited`, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Completed', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByTitle('Disconnect (testuser)').click();
  await expect(page.getByLabel('Username')).toBeVisible();
});

test.describe('calendar editors', () => {
  // Share one authenticated session, not a page or browser storage. These tests
  // restore changed preferences and never sign out during another editor's test.
  let session: BrowserContext;
  test.beforeAll(async ({ browser }) => {
    // A worker restarted for a phone-only test inherits the phone's context defaults.
    // Bootstrap the shared login at a fixed desktop width; test pages keep their own viewport.
    session = await browser.newContext({
      ...browserOptions, viewport: { width: 1360, height: 850 }, isMobile: false, hasTouch: false,
    });
    const page = await session.newPage();
    await login(page);
    await page.close();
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

  async function devCalendar(page: Page): Promise<string> {
    const { calendars } = await (await page.request.get('/api/calendars')).json();
    return calendars.find((c: { displayName: string }) => c.displayName === 'Calvora Dev').id;
  }

  test('preserves series dates when renaming from the third occurrence', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-13T10:00:00Z'));
    const calendarId = await devCalendar(page);
    const summary = `Daily ${crypto.randomUUID().slice(0, 8)}`;
    const created = await page.request.post('/api/events', { data: {
      calendarId, summary, timezone: 'Europe/Warsaw', rrule: 'FREQ=DAILY;COUNT=5',
      start: '2027-01-11T09:00:00Z', end: '2027-01-11T10:00:00Z',
    } });
    expect(created.status()).toBe(201);
    const { event } = await created.json();
    try {
      await page.goto('/');
      await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
      await write(page, 'PATCH', 'auth/preferences', () => page.keyboard.press('d'));
      await page.getByRole('main').getByText(summary, { exact: true }).click();
      const modal = page.getByRole('dialog');
      await expect(modal.getByRole('button', { name: 'Delete occurrence' })).toBeVisible();
      await modal.getByRole('button', { name: 'Entire series', exact: true }).click();
      const confirmation = page.waitForEvent('dialog').then(async dialog => {
        await dialog.dismiss();
        return dialog.message();
      });
      await modal.getByRole('button', { name: 'Delete', exact: true }).click();
      expect(await confirmation).toContain('Delete the entire series');
      expect(await confirmation).toContain('2027-01-13 10:00');
      await modal.getByPlaceholder('Add title').fill(`${summary} renamed`);
      await write(page, 'PATCH', 'events/', () => modal.getByRole('button', { name: 'Save Changes' }).click());
      const { occurrences } = await (await page.request.get('/api/events', { params: {
        start: '2027-01-08T00:00:00Z', end: '2027-01-21T00:00:00Z', calendarIds: calendarId,
      } })).json();
      expect(occurrences.filter((o: { uid: string }) => o.uid === event.uid)).toMatchObject(
        [11, 12, 13, 14, 15].map(day => ({ summary: `${summary} renamed`,
          startUtcMs: Date.UTC(2027, 0, day, 9), endUtcMs: Date.UTC(2027, 0, day, 10) })),
      );
    } finally {
      await page.request.delete(`/api/events/${encodeURIComponent(event.uid)}`, { params: { calendarId } });
      await page.request.patch('/api/auth/preferences', { data: { defaultView: 'week' } });
    }
  });

  test('preserves task due time when renaming', async ({ page }) => {
    const calendarId = await devCalendar(page);
    const summary = `Timed ${crypto.randomUUID().slice(0, 8)}`;
    const due = '2027-01-13T14:30:00.000Z';
    const created = await page.request.post('/api/todos', { data: { calendarId, summary, due } });
    expect(created.status()).toBe(201);
    const { todo } = await created.json();
    try {
      await page.goto('/');
      await page.getByRole('group', { name: summary }).getByLabel('Edit task').click();
      await page.locator(`input[value="${summary}"]`).fill(`${summary} renamed`);
      await write(page, 'PATCH', 'todos/', () => page.getByRole('button', { name: 'Save', exact: true }).click());
      const { todos } = await (await page.request.get('/api/todos')).json();
      expect(todos).toContainEqual(expect.objectContaining({ uid: todo.uid, summary: `${summary} renamed`, due }));
    } finally {
      await page.request.delete(`/api/todos/${encodeURIComponent(todo.uid)}`, { params: { calendarId } });
    }
  });

  test('sets, clears and keeps the time of a task deadline', async ({ page }) => {
    const calendarId = await devCalendar(page);
    const summary = `Deadline ${crypto.randomUUID().slice(0, 8)}`;
    const created = await page.request.post('/api/todos', {
      data: { calendarId, summary, due: '2027-01-13T00:00:00.000Z', dueIsAllDay: true },
    });
    expect(created.status()).toBe(201);
    const { todo } = await created.json();
    const saveDue = async (date: string, time: string) => {
      await page.getByRole('group', { name: summary }).getByLabel('Edit task').click();
      await page.getByLabel('Due date').fill(date);
      await page.getByLabel('Due time').fill(time);
      await write(page, 'PATCH', 'todos/', () => page.getByRole('button', { name: 'Save', exact: true }).click());
      const { todos } = await (await page.request.get('/api/todos')).json();
      return todos.find((item: { uid: string }) => item.uid === todo.uid);
    };
    try {
      expect(todo).toMatchObject({ due: '2027-01-13T00:00:00.000Z', dueIsAllDay: true });
      await page.goto('/');
      expect(await saveDue('2027-01-14', '')).toMatchObject({ due: '2027-01-14T00:00:00.000Z', dueIsAllDay: true });
      expect(await saveDue('2027-01-14', '15:30')).toMatchObject({ due: '2027-01-14T14:30:00.000Z', dueIsAllDay: false });
      expect(await saveDue('2027-01-15', '')).toMatchObject({ due: '2027-01-15T00:00:00.000Z', dueIsAllDay: true });
    } finally {
      await page.request.delete(`/api/todos/${encodeURIComponent(todo.uid)}`, { params: { calendarId } });
    }
  });

  test('keeps task drafts across resizing, Escape and a cancelled sign-out', async ({ page }) => {
    await page.goto('/');
    const input = page.getByPlaceholder('Add a task...');
    await input.fill('Private draft');
    await page.setViewportSize({ width: 360, height: 740 });
    const zone = page.getByLabel('Timezone', { exact: true });
    await expect(zone).toHaveValue('Europe/Warsaw');
    expect(await zone.evaluate(el => el.clientWidth)).toBeGreaterThan(300);
    const tasks = page.getByRole('button', { name: 'Show tasks sidebar' });
    await tasks.click();
    await expect(input).toHaveValue('Private draft');
    await page.keyboard.press('Escape');
    await expect(tasks).toBeFocused();
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByTitle('Disconnect (testuser)').click();
    await tasks.click();
    await expect(input).toHaveValue('Private draft');
    await input.clear();
  });

  test('preserves task draft after a failed create and allows retry', async ({ page }) => {
    await page.goto('/');
    const input = page.getByPlaceholder('Add a task...');
    const add = page.getByRole('button', { name: 'Add task' });
    const summary = `Retry ${crypto.randomUUID().slice(0, 8)}`;
    await input.fill(summary);
    await page.route('**/api/todos', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 503, json: { error: { message: 'Unavailable' } } }) : route.continue());
    await add.click();
    await expect(page.getByText(/Could not create task/)).toBeVisible();
    await expect(input).toHaveValue(summary);
    await page.unroute('**/api/todos');
    const saved = page.waitForResponse(r => r.url().endsWith('/api/todos') && r.request().method() === 'POST');
    await add.click();
    const { todo } = await (await saved).json();
    try {
      await expect(input).toHaveValue('');
      await page.reload();
      await expect(page.getByRole('group', { name: summary })).toHaveCount(1);
    } finally {
      await page.request.delete(`/api/todos/${encodeURIComponent(todo.uid)}`, { params: { calendarId: todo.calendarId } });
    }
  });

  test('refuses to sign out while a write is in flight', async ({ page }) => {
    await page.goto('/');
    const input = page.getByPlaceholder('Add a task...');
    await input.fill('Slow write');
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/todos', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      await held;
      await route.fulfill({ status: 503, json: { error: { message: 'Unavailable' } } });
    });
    let logouts = 0;
    page.on('request', r => { if (r.url().endsWith('/api/auth/logout')) logouts++; });
    await page.getByRole('button', { name: 'Add task' }).click();
    await page.getByTitle('Disconnect (testuser)').click();
    await expect(page.getByText('Wait for changes to finish saving.')).toBeVisible();
    release();
    await expect(page.getByText(/Could not create task/)).toBeVisible();
    await expect(input).toHaveValue('Slow write');
    expect(logouts).toBe(0);
    await input.clear();
  });

  test('retries a committed task after losing the response without duplicating it', async ({ page }) => {
    await page.goto('/');
    const summary = 'Uncertain ' + crypto.randomUUID();
    const input = page.getByPlaceholder('Add a task...');
    await input.fill(summary);
    const add = page.getByRole('button', { name: 'Add task' });
    await page.route('**/api/todos', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      await route.abort('failed');
    });
    try {
      await add.click();
      await expect(page.getByText(/Could not create task/)).toBeVisible();
      await expect(input).toHaveValue(summary);
      await page.unroute('**/api/todos');
      await write(page, 'POST', 'todos', () => add.click());
      await expect(input).toHaveValue('');
      await page.reload();
      await expect(page.getByRole('group', { name: summary })).toHaveCount(1);
    } finally {
      const { todos } = await (await page.request.get('/api/todos')).json();
      for (const todo of todos) if (todo.summary === summary) {
        await page.request.delete('/api/todos/' + encodeURIComponent(todo.uid), { params: { calendarId: todo.calendarId } });
      }
    }
  });

  async function refreshWhileEditing(page: Page) {
    const sync = page.waitForResponse(r => r.url().endsWith('/api/sync') && r.request().method() === 'POST');
    const calendars = page.waitForResponse(r => r.url().endsWith('/api/calendars') && r.request().method() === 'GET');
    await page.clock.fastForward(121_000);
    expect((await sync).status()).toBe(200);
    expect((await calendars).status()).toBe(200);
  }

  test('guards unsaved event edits and allows reverting or discarding them', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    const modal = page.getByRole('dialog');
    const title = modal.getByPlaceholder('Add title');
    const prompts: string[] = [];
    page.on('dialog', async prompt => {
      prompts.push(prompt.message());
      if (prompts.length === 4) await prompt.accept();
      else await prompt.dismiss();
    });
    await page.keyboard.press('n');
    await title.fill('Draft');
    await page.keyboard.press('Escape');
    await expect(title).toHaveValue('Draft');
    await modal.getByLabel('Close modal').click();
    await modal.click({ position: { x: 2, y: 2 } });
    await expect(title).toHaveValue('Draft');
    await title.fill('');
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    expect(prompts).toHaveLength(3);
    await page.keyboard.press('n');
    await modal.getByLabel('Add reminder').selectOption({ index: 1 });
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal).toBeHidden();
    expect(prompts).toEqual(Array(4).fill('Discard unsaved changes?'));
  });

  test('keeps unsaved event fields when background sync refreshes the calendars', async ({ page }) => {
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    await page.keyboard.press('n');
    const dialog = page.getByRole('dialog');
    const title = dialog.getByPlaceholder('Add title');
    await title.fill('Still editing');
    await refreshWhileEditing(page);
    await expect(page.getByRole('button', { name: 'Sync calendars' })).toBeEnabled();
    await expect(title).toHaveValue('Still editing');
    page.once('dialog', prompt => prompt.accept());
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });

  test('adds, keeps and removes event reminders in the saved calendar file', async ({ page }) => {
    const event = `Reminder ${crypto.randomUUID().slice(0, 8)}`;
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    await page.keyboard.press('n');
    const modal = page.getByRole('dialog');
    await modal.getByRole('combobox', { name: 'Calendar', exact: true }).selectOption({ label: 'Calvora Dev' });
    await modal.getByPlaceholder('Add title').fill(event);
    const add = modal.getByLabel('Add reminder');
    await add.selectOption({ label: '1 day before' });
    await add.selectOption({ label: '15 minutes before' });
    await write(page, 'POST', 'events', () => modal.getByRole('button', { name: 'Create Event' }).click());
    await expect(modal).toBeHidden();

    await page.reload();
    await page.getByText(event, { exact: true }).click();
    const items = modal.getByRole('list', { name: 'Reminders' }).getByRole('listitem');
    await expect(items).toHaveText(['15 minutes before', '1 day before']);
    const exportEvent = () => downloadIcs(page, () =>
      modal.getByRole('button', { name: 'Export event as .ics', exact: true }).click());
    const saved = await exportEvent();
    expect(saved.match(/^BEGIN:VALARM\r?$/gm)).toHaveLength(2);
    expect(saved).toMatch(/^TRIGGER:-PT15M\r?$/m);
    expect(saved).toMatch(/^TRIGGER:-P1D\r?$/m);

    await modal.getByRole('button', { name: 'Remove reminder: 1 day before' }).click();
    await write(page, 'PATCH', 'events/', () => modal.getByRole('button', { name: 'Save Changes' }).click());
    await expect(modal).toBeHidden();
    await page.reload();
    await page.getByText(event, { exact: true }).click();
    await expect(items).toHaveText(['15 minutes before']);
    expect((await exportEvent()).match(/^BEGIN:VALARM\r?$/gm)).toHaveLength(1);
    await write(page, 'DELETE', 'events/', () => modal.getByRole('button', { name: 'Delete', exact: true }).click());
    await expect(page.getByText(event, { exact: true })).toHaveCount(0);
  });

  test('shows an opted-in reminder once and remembers the choice after a reload', async ({ page }) => {
    // Record notifications in the page: headless browsers have no notification centre to inspect.
    await page.addInitScript(() => {
      const shown: string[] = [];
      class FakeNotification {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
        onclick: (() => void) | null = null;
        constructor(title: string) { shown.push(title); }
        close() {}
      }
      Object.assign(window, { Notification: FakeNotification, shownNotifications: shown });
    });
    const shown = () => page.evaluate(() =>
      (window as unknown as { shownNotifications: string[] }).shownNotifications);
    // At a full hour, a new event defaults to 30 minutes later.
    const tomorrow = new Date(Date.now() + 86_400_000);
    tomorrow.setUTCHours(8, 0, 0, 0);
    await page.clock.install({ time: tomorrow });
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();

    const event = `Notify ${crypto.randomUUID().slice(0, 8)}`;
    await page.keyboard.press('n');
    const modal = page.getByRole('dialog');
    await modal.getByRole('combobox', { name: 'Calendar', exact: true }).selectOption({ label: 'Calvora Dev' });
    await modal.getByPlaceholder('Add title').fill(event);
    await modal.getByLabel('Add reminder').selectOption({ label: '15 minutes before' });
    const optIn = modal.getByRole('checkbox', { name: /Show notifications for all visible calendars/ });
    await expect(optIn).not.toBeChecked();
    await optIn.click();
    await expect(optIn).toBeChecked();
    await write(page, 'POST', 'events', () => modal.getByRole('button', { name: 'Create Event' }).click());
    await expect(modal).toBeHidden();

    // The reminder query covers a month, unlike the visible week.
    const loaded = page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname === '/api/events' && Date.parse(url.searchParams.get('end') ?? '') -
        Date.parse(url.searchParams.get('start') ?? '') > 20 * 86_400_000;
    });
    await page.reload();
    expect((await loaded).status()).toBe(200);
    await expect(page.getByText(event, { exact: true })).toBeVisible();
    expect(await shown()).not.toContain(event);
    await page.clock.fastForward(16 * 60_000);
    await expect.poll(async () => (await shown()).filter(title => title === event)).toHaveLength(1);
    await page.clock.fastForward(60_000);
    expect((await shown()).filter(title => title === event)).toHaveLength(1);

    await page.getByText(event, { exact: true }).click();
    await expect(optIn).toBeChecked();
    await optIn.click();
    await expect(optIn).not.toBeChecked();
    await write(page, 'DELETE', 'events/', () => modal.getByRole('button', { name: 'Delete', exact: true }).click());
    await expect(page.getByText(event, { exact: true })).toHaveCount(0);
  });

  test('applies week start and 12-hour time at once and keeps them after a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 850 });
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    const weekStart = page.getByLabel('Week starts on');
    const timeFormat = page.getByLabel('Time format');
    const firstWeekday = async () => {
      const date = await page.locator('[data-grid-date]').first().getAttribute('data-grid-date');
      return new Date(`${date}T12:00:00Z`).getUTCDay();
    };
    await expect(weekStart).toHaveValue('0');
    await expect(timeFormat).toHaveValue('24h');
    await expect.poll(firstWeekday).toBe(1);
    await expect(page.getByText('15:00', { exact: true })).toBeVisible();

    await weekStart.selectOption({ label: 'Sunday' });
    await timeFormat.selectOption({ label: '12-hour' });
    await expect.poll(firstWeekday).toBe(0);
    await expect(page.getByText('3 PM', { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    await expect(weekStart).toHaveValue('6');
    await expect(timeFormat).toHaveValue('12h');
    await expect.poll(firstWeekday).toBe(0);
    await expect(page.getByText('3 PM', { exact: true })).toBeVisible();
  });

  test('keeps an all-day event on its chosen date after reloading and saving again', async ({ page }) => {
    const event = `Holiday ${crypto.randomUUID().slice(0, 8)}`;
    await page.setViewportSize({ width: 1360, height: 850 });
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    await page.keyboard.press('n');
    const modal = page.getByRole('dialog');
    const dates = modal.locator('input[type="date"]');
    const shown = page.getByRole('main').getByText(event, { exact: true });
    await modal.getByRole('combobox', { name: 'Calendar', exact: true }).selectOption({ label: 'Calvora Dev' });
    await modal.getByPlaceholder('Add title').fill(event);
    await modal.getByRole('checkbox', { name: /All-day event/ }).check();
    const day = await dates.first().inputValue();
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await dates.last().fill(day);
    await write(page, 'POST', 'events', () => modal.getByRole('button', { name: 'Create Event' }).click());
    await expect(modal).toBeHidden();

    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const expectSavedDates = async () => {
      await page.reload();
      await expect(shown).toHaveCount(1);
      await shown.click();
      await expect(dates.first()).toHaveValue(day);
      await expect(dates.last()).toHaveValue(day);
      const ics = await downloadIcs(page, () =>
        modal.getByRole('button', { name: 'Export event as .ics', exact: true }).click());
      expect(ics).toContain(`DTSTART;VALUE=DATE:${day.replaceAll('-', '')}`);
      expect(ics).toContain(`DTEND;VALUE=DATE:${next.replaceAll('-', '')}`);
    };
    await expectSavedDates();
    await write(page, 'PATCH', 'events/', () => modal.getByRole('button', { name: 'Save Changes' }).click());
    await expect(modal).toBeHidden();
    await expectSavedDates();
    await write(page, 'DELETE', 'events/', () => modal.getByRole('button', { name: 'Delete', exact: true }).click());
    await expect(shown).toHaveCount(0);
  });

  test('moves events in Month view, keeping local time and the rest of a series', async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 850 });
    await page.clock.setFixedTime(new Date('2026-10-14T10:00:00+02:00'));
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    const { calendars } = await (await page.request.get('/api/calendars')).json() as {
      calendars: Array<{ id: string; displayName: string }>;
    };
    const calendarId = calendars.find(c => c.displayName === 'Calvora Dev')!.id;
    const id = crypto.randomUUID().slice(0, 6);
    const uids: string[] = [];
    const create = async (data: object) => {
      const response = await page.request.post('/api/events', { data: { calendarId, timezone: 'Europe/Warsaw', ...data } });
      expect(response.status()).toBe(201);
      uids.push((await response.json()).event.uid);
    };
    const view = (name: string) => page.getByRole('group', { name: 'Calendar view' }).getByRole('button', { name });
    const on = (day: string, text: string) =>
      page.locator(`[data-month-date="2026-10-${day}"]`).getByRole('button').filter({ hasText: text });
    const drag = async (text: string, from: string, to: string) => {
      const source = await on(from, text).boundingBox();
      const target = await page.locator(`[data-month-date="2026-10-${to}"]`).boundingBox();
      if (!source || !target) throw new Error('Missing month cell');
      await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
    };
    const series = `Series ${id}`;
    const trip = `Trip ${id}`;
    try {
      await create({ summary: series, start: '2026-10-13T08:00:00.000Z', end: '2026-10-13T09:30:00.000Z', rrule: 'FREQ=WEEKLY;COUNT=2' });
      await create({ summary: trip, start: '2026-10-21T00:00:00.000Z', end: '2026-10-23T00:00:00.000Z', isAllDay: true });
      await page.reload();
      await write(page, 'PATCH', 'auth/preferences', () => view('Month').click());
      await expect(on('20', series)).toHaveAttribute('title', /^10:00 /);

      await drag(series, '20', '27');
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await expect(on('20', series)).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // Clocks go back on 25 October; the event must stay at 10:00.
      await drag(series, '20', '27');
      await write(page, 'PATCH', 'events/', () => page.mouse.up());
      await drag(trip, '22', '29');
      await write(page, 'PATCH', 'events/', () => page.mouse.up());
      await page.reload();
      await expect(on('27', series)).toHaveAttribute('title', /^10:00 /);
      await expect(on('13', series)).toHaveAttribute('title', /^10:00 /);
      await expect(on('20', series)).toHaveCount(0);
      for (const day of ['28', '29']) await expect(on(day, trip)).toBeVisible();
      for (const day of ['21', '22', '27', '30']) await expect(on(day, trip)).toHaveCount(0);
    } finally {
      for (const uid of uids) {
        await page.request.delete(`/api/events/${encodeURIComponent(uid)}`, { params: { calendarId } });
      }
      // Other tests share this session and expect the week view.
      await write(page, 'PATCH', 'auth/preferences', () => view('Week').click());
    }
  });

  test('switches the interface to Polish and remembers the choice', async ({ page }) => {
    await page.setViewportSize({ width: 1360, height: 850 });
    await page.goto('/');
    await page.getByLabel('Language').selectOption('pl');
    try {
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
      const views = page.getByRole('group', { name: 'Widok kalendarza' });
      await expect(views.getByRole('button', { name: 'Tydzień' })).toBeVisible();
      await page.getByRole('button', { name: 'Nowe wydarzenie', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Utwórz wydarzenie' });
      await expect(editor.getByPlaceholder('Dodaj tytuł')).toBeVisible();
      await editor.getByRole('button', { name: 'Anuluj' }).click();
    } finally {
      await page.getByLabel('Język').selectOption('en');
    }
    await expect(page.getByRole('button', { name: 'New event', exact: true })).toBeVisible();
  });

  test('creates and renames a real calendar, preserving its draft across background sync', async ({ page }) => {
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    const suffix = crypto.randomUUID().slice(0, 8);
    const original = `Łódź & <Work> ${suffix}`;
    const renamed = `Zespół & Biuro ${suffix}`;
    const before = await page.request.get('/api/calendars');
    expect(before.status()).toBe(200);
    const existing = (await before.json()).calendars as Array<{ href: string }>;
    const add = page.getByRole('button', { name: 'New calendar', exact: true });
    await add.click();
    const createDialog = page.getByRole('dialog', { name: 'New calendar' });
    const input = createDialog.getByRole('textbox', { name: 'Calendar name' });
    const submit = createDialog.getByRole('button', { name: 'Create calendar' });
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('maxlength', '120');
    await expect(submit).toBeDisabled();
    await input.fill('   ');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(submit).toBeDisabled();
    await input.press('Escape');
    await expect(createDialog).toBeHidden();
    await expect(add).toBeFocused();
    await add.click();
    await expect(input).toHaveValue('');
    await input.fill(`  ${original}  `);
    const response = page.waitForResponse(r => r.url().endsWith('/api/calendars') && r.request().method() === 'POST');
    await input.press('Enter');
    const created = await response;
    expect(created.status()).toBe(201);
    const { calendar } = await created.json() as { calendar: { id: string; href: string; displayName: string } };
    expect(calendar.href).toMatch(/^\/testuser\/[0-9a-f-]{36}\/$/i);
    expect(existing.some(item => item.href === calendar.href)).toBe(false);
    try {
      expect(calendar.displayName).toBe(original);
      await expect(createDialog).toBeHidden();
      await expect(page.getByLabel(`Toggle ${original}`)).toHaveAttribute('aria-pressed', 'true');
      await page.reload();
      await page.getByRole('button', { name: `Rename ${original}`, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Rename calendar' });
      const name = dialog.getByRole('textbox', { name: 'Calendar name' });
      const save = dialog.getByRole('button', { name: 'Save name' });
      await expect(name).toHaveValue(original);
      await expect(save).toBeDisabled();
      await name.fill(renamed);
      await refreshWhileEditing(page);
      await expect(name).toHaveValue(renamed);
      await write(page, 'PATCH', `calendars/${calendar.id}`, () => save.click());
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel(`Toggle ${renamed}`)).toBeVisible();
      await page.reload();
      await expect(page.getByLabel(`Toggle ${renamed}`)).toBeVisible();
      await expect(page.getByLabel(`Toggle ${original}`)).toHaveCount(0);
      await page.keyboard.press('n');
      const event = page.getByRole('dialog', { name: 'Create event' });
      await expect(event.getByRole('option', { name: renamed, exact: true })).toHaveAttribute('value', calendar.id);
      await event.getByRole('button', { name: 'Cancel' }).click();
    } finally {
      // Remove only this test's newly generated UUID collection on disposable Radicale.
      const removed = await page.request.delete(`http://radicale:5232${calendar.href}`, {
        headers: { Authorization: `Basic ${btoa('testuser:testpass')}` }, maxRedirects: 0,
      });
      expect([200, 204]).toContain(removed.status());
      const synced = await page.request.post('/api/sync', { data: { forceFull: true } });
      expect(synced.status()).toBe(200);
      const remaining = (await (await page.request.get('/api/calendars')).json()).calendars as Array<{ id: string }>;
      expect(remaining.some(item => item.id === calendar.id)).toBe(false);
    }
  });

  test('previews an .ics file, imports a series and task once, and skips existing UIDs', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    const suffix = crypto.randomUUID();
    const displayName = `Import QA ${suffix.slice(0, 8)}`;
    const before = await page.request.get('/api/calendars');
    expect(before.status()).toBe(200);
    const existing = (await before.json()).calendars as Array<{ href: string }>;
    const created = await page.request.post('/api/calendars', { data: { displayName } });
    expect(created.status()).toBe(201);
    const { calendar } = await created.json() as { calendar: { id: string; href: string } };
    expect(calendar.href).toMatch(/^\/testuser\/[0-9a-f-]{36}\/$/i);
    expect(existing.some(item => item.href === calendar.href)).toBe(false);
    const seriesUid = `series-${suffix}`;
    const taskUid = `task-${suffix}`;
    const source = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calvora//Browser test//EN',
      'BEGIN:VEVENT', `UID:${seriesUid}`, 'DTSTAMP:20280101T100000Z',
      'DTSTART:20280103T090000Z', 'DTEND:20280103T100000Z', 'SUMMARY:Łódź — warsztaty',
      'RRULE:FREQ=DAILY;COUNT=2', 'X-CALVORA-QA:preserved',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Prepare', 'END:VALARM',
      'END:VEVENT', 'BEGIN:VEVENT', `UID:${seriesUid}`, 'DTSTAMP:20280101T100000Z',
      'RECURRENCE-ID:20280104T090000Z', 'DTSTART:20280104T120000Z',
      'DTEND:20280104T130000Z', 'SUMMARY:Rescheduled workshop', 'END:VEVENT',
      'BEGIN:VTODO', `UID:${taskUid}`, 'DTSTAMP:20280101T100000Z',
      'SUMMARY:Przygotować materiały', 'STATUS:NEEDS-ACTION', 'END:VTODO',
      'END:VCALENDAR', '',
    ].join('\r\n');
    const file = { name: 'workshops.ics', mimeType: 'text/calendar', buffer: Buffer.from(source) };
    let confirmations = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith(`/calendars/${calendar.id}/import`)) confirmations++;
    });
    try {
      await page.reload();
      const opener = page.getByRole('button', { name: 'Import .ics', exact: true });
      const dialog = page.getByRole('dialog', { name: 'Import .ics', exact: true });
      const destination = dialog.getByRole('combobox', { name: 'Destination calendar' });
      const upload = dialog.getByLabel('iCalendar file');
      const preview = dialog.getByRole('button', { name: 'Preview', exact: true });
      const confirm = dialog.getByRole('button', { name: 'Import 2 items', exact: true });
      const openPreview = async () => {
        await opener.click();
        await expect(dialog).toBeVisible();
        await expect(preview).toBeDisabled();
        await destination.selectOption(calendar.id);
        await upload.setInputFiles(file);
        await preview.click();
        await expect(dialog.getByText('Łódź — warsztaty', { exact: true })).toBeVisible();
        await expect(dialog.getByText('Przygotować materiały', { exact: true })).toBeVisible();
      };
      await openPreview();
      await expect(dialog.getByText('1 override', { exact: true })).toBeVisible();
      await expect(confirm).toBeEnabled();
      expect(confirmations).toBe(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
      expect(confirmations).toBe(0);

      await openPreview();
      const completed = page.waitForResponse(response => response.url().endsWith(`/calendars/${calendar.id}/import`));
      await confirm.click();
      const result = await completed;
      expect(result.status()).toBe(200);
      expect((await result.json()).items).toEqual([
        expect.objectContaining({ uid: seriesUid, status: 'imported', overrides: 1 }),
        expect.objectContaining({ uid: taskUid, status: 'imported', overrides: 0 }),
      ]);
      await expect(dialog.getByText('Imported', { exact: true })).toHaveCount(2);
      expect(confirmations).toBe(1);
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();

      const exported = await page.request.get(`/api/calendars/${calendar.id}/export.ics`);
      expect(exported.status()).toBe(200);
      const saved = (await exported.text()).replace(/\r?\n[ \t]/g, '');
      expect(saved.split(`UID:${seriesUid}`)).toHaveLength(3);
      expect(saved.split(`UID:${taskUid}`)).toHaveLength(2);
      expect(saved).toContain('RECURRENCE-ID:20280104T090000Z');
      expect(saved).toContain('BEGIN:VALARM');
      expect(saved).toContain('X-CALVORA-QA:preserved');

      await openPreview();
      await expect(dialog.getByText('Duplicate', { exact: true })).toHaveCount(2);
      await expect(dialog.getByRole('button', { name: /^Import \d+ items?$/, disabled: false })).toHaveCount(0);
      await page.keyboard.press('Escape');
      expect(confirmations).toBe(1);
    } finally {
      // Only remove the newly created UUID collection on disposable Radicale.
      const removed = await page.request.delete(`http://radicale:5232${calendar.href}`, {
        headers: { Authorization: `Basic ${btoa('testuser:testpass')}` }, maxRedirects: 0,
      });
      expect([200, 204]).toContain(removed.status());
      const synced = await page.request.post('/api/sync', { data: { forceFull: true } });
      expect(synced.status()).toBe(200);
    }
  });

  test.describe('phone drawer', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } });

    test('lists upcoming events in Agenda and keeps the main actions at the bottom', async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-10-14T10:00:00+02:00'));
      const { calendars } = await (await page.request.get('/api/calendars')).json() as {
        calendars: Array<{ id: string; displayName: string }>;
      };
      const calendar = calendars.find(c => c.displayName === 'Calvora Dev')!;
      const summary = `Agenda ${crypto.randomUUID().slice(0, 8)}`;
      const created = await page.request.post('/api/events', {
        data: {
          calendarId: calendar.id, summary, timezone: 'Europe/Warsaw',
          start: '2026-10-20T08:00:00.000Z', end: '2026-10-20T09:30:00.000Z',
        },
      });
      expect(created.status()).toBe(201);
      const { event } = await created.json();
      try {
        await page.goto('/');
        await page.getByRole('button', { name: 'Agenda', exact: true }).tap();
        const day = page.getByRole('main').locator('section').filter({ hasText: 'Tuesday, October 20' });
        const row = day.getByRole('button').filter({ hasText: summary });
        await expect(row).toContainText('10:00');
        await expect(row).toContainText('11:30');
        for (const name of ['Open calendars', 'Search events and tasks', 'Show tasks sidebar', 'New event']) {
          const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
          expect(box.y, name).toBeGreaterThan(660);
          expect(box.y + box.height, name).toBeLessThanOrEqual(740);
          expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
        }
        const overflow = await page.locator('header, main, body').evaluateAll(elements =>
          elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.tagName));
        expect(overflow).toEqual([]);
        await row.tap();
        await expect(page.getByRole('dialog').getByPlaceholder('Add title')).toHaveValue(summary);
      } finally {
        const removed = await page.request.delete(`/api/events/${encodeURIComponent(event.uid)}`, {
          params: { calendarId: calendar.id, etag: event.etag },
        });
        expect(removed.status()).toBe(200);
      }
    });

    test('rejects oversized and invalid UTF-8 files locally and returns to the calendar drawer', async ({ page }) => {
      let requests = 0;
      page.on('request', request => {
        if (/\/calendars\/[^/]+\/import(?:\/preview)?$/.test(request.url())) requests++;
      });
      await page.goto('/');
      await page.getByRole('button', { name: 'Open calendars' }).tap();
      const drawer = page.getByRole('dialog', { name: 'Calendars', exact: true });
      const opener = drawer.getByRole('button', { name: 'Import .ics', exact: true });
      await opener.tap();
      const dialog = page.getByRole('dialog', { name: 'Import .ics', exact: true });
      const upload = dialog.getByLabel('iCalendar file');
      const preview = dialog.getByRole('button', { name: 'Preview', exact: true });
      await dialog.getByRole('combobox', { name: 'Destination calendar' }).selectOption({ label: 'Calvora Dev' });
      await upload.setInputFiles({ name: 'big.ics', mimeType: 'text/calendar', buffer: Buffer.alloc(256 * 1024 + 1, 65) });
      await expect(dialog.getByRole('alert')).toContainText('256 KiB');
      await expect(preview).toBeDisabled();
      await upload.setInputFiles({ name: 'bad.ics', mimeType: 'text/calendar', buffer: Buffer.from([0xc3, 0x28]) });
      await expect(dialog.getByRole('alert')).toContainText('UTF-8');
      await expect(preview).toBeDisabled();
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).tap();
      await expect(dialog).toBeHidden();
      await expect(drawer).toBeVisible();
      await expect(opener).toBeVisible();
      expect(requests).toBe(0);
    });

    test('retains a rejected rename, supports cancellation and hides read-only actions', async ({ page }) => {
      let denied = 0;
      await page.route('**/api/calendars/*', async route => {
        if (route.request().method() !== 'PATCH') return route.continue();
        denied++;
        await route.fulfill({ status: 403, json: { error: {
          code: 'CALENDAR_WRITE_DENIED', message: 'The CalDAV server denied this calendar change.',
        } } });
      });
      await page.goto('/');
      const open = page.getByRole('button', { name: 'Open calendars' });
      await open.tap();
      const drawer = page.getByRole('dialog', { name: 'Calendars', exact: true });
      const rename = drawer.getByRole('button', { name: 'Rename Calvora Dev' });
      await rename.tap();
      const dialog = page.getByRole('dialog', { name: 'Rename calendar' });
      const name = dialog.getByRole('textbox', { name: 'Calendar name' });
      await name.fill('Mobile draft');
      await dialog.getByRole('button', { name: 'Save name' }).tap();
      await expect(dialog.getByRole('alert')).toContainText('denied');
      await expect(name).toHaveValue('Mobile draft');
      expect(denied).toBe(1);
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await dialog.getByRole('button', { name: 'Cancel' }).tap();
      await expect(dialog).toBeHidden();
      await expect(drawer).toBeVisible();
      await expect(rename).toBeVisible();
      await expect(drawer.getByLabel('Toggle Mobile draft')).toHaveCount(0);
      const addCalendar = drawer.getByRole('button', { name: 'New calendar' });
      await addCalendar.focus();
      await addCalendar.press('Enter');
      await expect(page.getByRole('dialog', { name: 'New calendar' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toBeVisible();
      await expect(addCalendar).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();

      // Simulate a read-only discovery without changing the seeded DAV collection.
      await page.route('**/api/calendars', async route => {
        const response = await route.fetch();
        const { calendars } = await response.json() as { calendars: Array<{ displayName: string }> };
        await route.fulfill({ response, json: { calendars: calendars.map(cal => ({ ...cal, readOnly: true })) } });
      });
      await page.reload();
      await open.tap();
      await expect(drawer.getByLabel('Toggle Calvora Dev')).toBeVisible();
      await expect(rename).toHaveCount(0);
      await expect(drawer.getByTitle('Read-only calendar').first()).toBeVisible();
    });
  });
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
  await submitLogin(page);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.request.post('/api/auth/logout');
});

test('search opens an event outside the current week and focuses a completed task on mobile', async ({ page }) => {
  await page.clock.install();
  const term = `Łódź ${crypto.randomUUID().slice(0, 8)}`;
  const task = `Pack for ${term}`;
  const connected = await login(page);
  const { calendars } = await connected.json() as {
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
    await expect(search.getByRole('listbox').getByRole('option')).toHaveCount(2);
    const selected = search.getByRole('listbox').getByRole('option', { selected: true });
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
    await expect(search.getByRole('listbox').getByRole('option')).toHaveCount(2);
    await input.press('ArrowDown');
    await expect(selected).toContainText(task);

    // A write outside the UI should update an open search on the next sync.
    const removed = await removeEvent();
    expect(removed.status()).toBe(200);
    eventRemoved = true;
    await page.clock.fastForward(121_000);
    await expect(search.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await expect(selected).toContainText(task);
    await search.getByRole('listbox').getByRole('option', { name: task }).click();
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
    const { calendars } = await (await connect(page)).json() as {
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

test('offers an installable app without a service worker', async ({ page }) => {
  await page.goto('/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const response = await page.request.get(href!);
  expect(response.status()).toBe(200);
  const manifest = JSON.parse(await response.text()) as {
    start_url: string; display: string; icons: Array<{ src: string; sizes: string }>;
  };
  expect(manifest).toMatchObject({ start_url: '/', display: 'standalone' });
  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  for (const icon of [...manifest.icons, { src: touchIcon!, sizes: '180x180' }]) {
    const size = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, icon.src);
    expect(size).toBe(icon.sizes);
  }
  // Private calendar responses must not be stored for offline use.
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});
