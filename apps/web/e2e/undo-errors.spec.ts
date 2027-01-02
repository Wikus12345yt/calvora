import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

const dav = 'http://radicale:5232';
const davAuth = { Authorization: `Basic ${btoa('testuser:testpass')}` };
const DAY = 86_400_000;

test.use({ ...browserOptions, viewport: { width: 1360, height: 850 } });

test.describe('undo and recurring search', () => {
  let session: BrowserContext;
  let calendar: { id: string; href: string };
  test.beforeAll(async ({ browser }) => {
    session = await signIn(browser);
    const { calendars } = await (await session.request.get('/api/calendars')).json();
    calendar = calendars.find((c: { displayName: string }) => c.displayName === 'Calvora Dev');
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

  async function create(page: Page, kind: 'events' | 'todos', data: Record<string, unknown>): Promise<string> {
    const created = await page.request.post(`/api/${kind}`, { data: { calendarId: calendar.id, ...data } });
    expect(created.status()).toBe(201);
    const body = await created.json();
    return (body.todo ?? body.event).uid;
  }
  async function remove(page: Page, kind: 'events' | 'todos', uid: string) {
    await page.request.delete(`/api/${kind}/${encodeURIComponent(uid)}`, { params: { calendarId: calendar.id } });
  }
  const resource = (uid: string) => `${dav}${calendar.href.replace(/\/?$/, '/')}${uid}.ics`;
  const undone = (page: Page) => page.waitForResponse(r => new URL(r.url()).pathname === '/api/undo');

  test('restores a deleted task from the keyboard', async ({ page }) => {
    const summary = `Undo task ${crypto.randomUUID().slice(0, 8)}`;
    const uid = await create(page, 'todos', { summary });
    try {
      await page.goto('/');
      const row = page.getByRole('complementary', { name: 'Task list' }).getByRole('group', { name: summary });
      await row.getByLabel('Delete task').click();
      await expect(page.getByText(`Deleted "${summary}".`)).toBeVisible();
      await expect(row).toHaveCount(0);
      expect((await page.request.get(resource(uid), { headers: davAuth })).status()).toBe(404);

      const undo = page.getByRole('button', { name: 'Undo', exact: true });
      await undo.focus();
      const response = undone(page);
      await page.keyboard.press('Enter');
      expect((await response).status()).toBe(200);
      await expect(page.getByText(`Restored "${summary}".`)).toBeVisible();
      await expect(row).toBeVisible();
      await expect(undo).toHaveCount(0);
      expect((await page.request.get(resource(uid), { headers: davAuth })).status()).toBe(200);
    } finally {
      await remove(page, 'todos', uid);
    }
  });

  test('offers undo inside the task drawer at 360 px and allows another try after a failure', async ({ page }) => {
    const summary = `Undo drawer ${crypto.randomUUID().slice(0, 8)}`;
    const uid = await create(page, 'todos', { summary });
    try {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.goto('/');
      await page.getByRole('navigation', { name: 'Main actions' }).getByRole('button', { name: 'Show tasks sidebar' }).click();
      const drawer = page.getByRole('dialog', { name: 'Tasks' });
      const row = drawer.getByRole('group', { name: summary });
      await row.getByLabel('Delete task').click();

      await page.route('**/api/undo', route => route.fulfill({ status: 502, json: {
        error: { code: 'CALDAV_UPSTREAM_ERROR', message: 'Failed to reach CalDAV server' },
      } }), { times: 1 });
      const undo = drawer.getByRole('button', { name: 'Undo', exact: true });
      await undo.click();
      await expect(drawer.getByText('Could not undo: Failed to reach CalDAV server')).toBeVisible();
      expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await undo.click();
      await expect(row).toBeVisible();
      await expect(undo).toHaveCount(0);
    } finally {
      await remove(page, 'todos', uid);
    }
  });

  test('restores one occurrence, but never over a newer version on the server', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-03-10T10:00:00Z'));
    const summary = `Undo series ${crypto.randomUUID().slice(0, 8)}`;
    const uid = await create(page, 'events', { summary, rrule: 'FREQ=DAILY;COUNT=3', timezone: 'Europe/Warsaw',
      start: '2027-03-09T12:00:00Z', end: '2027-03-09T13:00:00Z' });
    try {
      await page.goto('/');
      const shown = page.getByRole('main').getByText(summary, { exact: true });
      await expect(shown).toHaveCount(3);
      const deleteFirst = async () => {
        await shown.first().click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete occurrence' }).click();
        await expect(shown).toHaveCount(2);
      };
      await deleteFirst();
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(shown).toHaveCount(3);

      await deleteFirst();
      await expect(page.getByText(`Deleted "${summary}".`)).toBeVisible();
      const current = await page.request.get(resource(uid), { headers: davAuth });
      const edited = await page.request.put(resource(uid), {
        headers: { ...davAuth, 'Content-Type': 'text/calendar; charset=utf-8', 'If-Match': current.headers()['etag']! },
        data: (await current.text()).replace(`SUMMARY:${summary}`, `SUMMARY:${summary} newer`),
      });
      expect(edited.ok()).toBe(true);
      const response = undone(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      expect((await response).status()).toBe(409);
      await expect(page.getByText('Nothing was restored.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
      expect(await (await page.request.get(resource(uid), { headers: davAuth })).text()).toContain(`${summary} newer`);
    } finally {
      await page.request.post('/api/sync', { data: {} });
      await remove(page, 'events', uid);
    }
  });

  test('search opens the next occurrence of a series and leaves out dates without one', async ({ page }) => {
    const summary = `Search series ${crypto.randomUUID().slice(0, 8)}`;
    // The server uses the real time, so the dates are relative: the next occurrence is in two days.
    const next = Math.floor(Date.now() / DAY) * DAY + 2 * DAY + 10 * 3_600_000;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const uid = await create(page, 'events', { summary, rrule: 'FREQ=WEEKLY',
      start: new Date(next - 28 * DAY).toISOString(), end: new Date(next - 28 * DAY + 3_600_000).toISOString() });
    try {
      await page.goto('/');
      await page.getByRole('button', { name: 'Search events and tasks' }).first().click();
      const search = page.getByRole('dialog', { name: 'Search events and tasks' });
      const input = search.getByRole('combobox', { name: 'Search events and tasks' });
      const option = search.getByRole('option').filter({ hasText: summary });
      await input.fill(summary);
      await search.getByText('Filters and sorting').click();
      await search.getByLabel('From date').fill(day(next + DAY));
      await search.getByLabel('To date').fill(day(next + 3 * DAY));
      await expect(search.getByRole('status')).toContainText('No matching');
      await search.getByLabel('To date').fill(day(next + 7 * DAY));
      await expect(option).toContainText(day(next + 7 * DAY));
      await search.getByLabel('From date').fill('');
      await search.getByLabel('To date').fill('');
      await expect(option).toContainText(day(next));
      await option.click();
      await expect(page.getByRole('dialog').getByPlaceholder('Add title')).toHaveValue(summary);
      await expect(page.getByRole('dialog').locator('input[type="datetime-local"]').first()).toHaveValue(new RegExp(`^${day(next)}T`));
    } finally {
      await remove(page, 'events', uid);
    }
  });
});

test('the login screen translates server errors', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('calvora-language', 'pl'));
  const errors = [
    [401, 'UNAUTHORIZED', 'Invalid CalDAV username or password', 'Nieprawidłowa nazwa użytkownika lub hasło'],
    [429, 'RATE_LIMITED', 'Too many connection attempts. Try again in 42 seconds.', 'Spróbuj ponownie za 42 s.'],
    [418, 'FUTURE_CODE', 'A message from a newer server.', 'A message from a newer server.'],
  ] as const;
  let index = 0;
  await page.route('**/api/auth/connect', route => {
    const [status, code, message] = errors[index++]!;
    return route.fulfill({ status, json: { error: { code, message } } });
  });
  await page.goto('/');
  await page.getByLabel('Adres serwera CalDAV').fill('http://radicale:5232/');
  await page.getByLabel('Nazwa użytkownika').fill('testuser');
  await page.getByLabel('Hasło', { exact: true }).fill('wrong');
  for (const [, , , text] of errors) {
    await page.getByRole('button', { name: 'Połącz konto CalDAV' }).click();
    await expect(page.getByText(text)).toBeVisible();
  }
});
