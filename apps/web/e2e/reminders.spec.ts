import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

test.use({ ...browserOptions, viewport: { width: 1360, height: 850 } });

const MINUTE = 60_000;

test.describe('reminders', () => {
  // One login for the file; each test removes what it created.
  let session: BrowserContext;
  let calendarId = '';
  test.beforeAll(async ({ browser }) => {
    session = await signIn(browser);
    const { calendars } = await (await session.request.get('/api/calendars')).json();
    calendarId = calendars.find((c: { displayName: string }) => c.displayName === 'Calvora Dev').id;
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

  async function createTask(page: Page, data: Record<string, unknown>): Promise<string> {
    const created = await page.request.post('/api/todos', { data: { calendarId, ...data } });
    expect(created.status()).toBe(201);
    return (await created.json()).todo.uid;
  }
  async function findTask(page: Page, summary: string) {
    const { todos } = await (await page.request.get('/api/todos', { params: { status: 'all' } })).json();
    return todos.find((todo: { summary: string }) => todo.summary === summary);
  }
  async function removeTask(page: Page, summary: string) {
    const todo = await findTask(page, summary);
    if (todo) await page.request.delete(`/api/todos/${encodeURIComponent(todo.uid)}`, { params: { calendarId } });
  }
  /** Records notifications in the page and turns reminders on for this browser before it loads. */
  async function stubNotifications(page: Page) {
    const { account } = await (await page.request.get('/api/auth/session')).json();
    await page.addInitScript((key) => {
      const shown: string[] = [];
      class FakeNotification {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
        onclick: (() => void) | null = null;
        constructor(title: string) { shown.push(title); }
        close() {}
      }
      Object.assign(window, { Notification: FakeNotification, shownNotifications: shown });
      localStorage.setItem(key, 'on');
    }, `calvora-notifications:${account.id}`);
  }
  const shown = (page: Page, title: string) => page.evaluate((text) =>
    (window as unknown as { shownNotifications: string[] }).shownNotifications.filter((item) => item === text).length, title);
  const center = (page: Page) => page.getByRole('region', { name: 'Reminder center' });
  const bell = (page: Page) => page.getByRole('button', { name: /^Reminder center/ });

  test('edits task reminders, sends only changes and drops them with the due date', async ({ page }) => {
    const summary = `Remind ${crypto.randomUUID().slice(0, 8)}`;
    try {
      await createTask(page, { summary, due: '2030-01-10T10:00:00.000Z', reminderMinutes: [15] });
      await page.goto('/');
      const list = page.getByRole('complementary', { name: 'Task list' });
      const edit = () => list.getByRole('group', { name: summary }).getByLabel('Edit task').click();
      const save = async () => {
        const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/api/todos/'));
        await list.getByRole('button', { name: 'Save', exact: true }).click();
        expect((await response).status()).toBe(200);
        await expect(list.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
        return (await response).request().postDataJSON() as Record<string, unknown>;
      };
      await edit();
      const items = list.getByRole('list', { name: 'Reminders', exact: true }).getByRole('listitem');
      await expect(items).toHaveText(['15 minutes before']);
      await list.getByLabel('Add reminder', { exact: true }).selectOption({ label: 'At due time' });
      const sent = await save();
      expect(sent.reminderMinutes).toEqual([0, 15]);
      expect(sent).not.toHaveProperty('due');
      expect(sent).not.toHaveProperty('summary');

      await edit();
      await expect(items).toHaveText(['At due time', '15 minutes before']);
      await list.getByLabel('Due date').fill('');
      await expect(list.getByRole('note')).toContainText('Removing the due date');
      await expect(items).toHaveCount(0);
      expect(await save()).not.toHaveProperty('reminderMinutes');
      expect(await findTask(page, summary)).toMatchObject({ due: null, reminderMinutes: [], otherAlarms: 0 });
    } finally {
      await removeTask(page, summary);
    }
  });

  test('shows a task reminder in the page, snoozes it across a reload and keeps a history', async ({ page }) => {
    const summary = `Snooze ${crypto.randomUUID().slice(0, 8)}`;
    const start = new Date(Date.now() + 86_400_000);
    start.setUTCHours(8, 0, 0, 0);
    try {
      await createTask(page, { summary, due: new Date(start.getTime() + 20 * MINUTE).toISOString(), reminderMinutes: [15] });
      await stubNotifications(page);
      await page.clock.install({ time: start });
      await page.goto('/');
      await expect(page.getByRole('group', { name: summary })).toBeVisible();
      await page.clock.fastForward(6 * MINUTE);
      const waiting = center(page).getByRole('list', { name: 'Waiting reminders' }).getByText(summary);
      await expect(waiting).toBeVisible();
      await expect.poll(() => shown(page, summary)).toBe(1);
      await expect(center(page)).toContainText('work only while Calvora is open');

      await center(page).getByRole('button', { name: `Snooze for 5 min: ${summary}` }).click();
      await expect(center(page)).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole('group', { name: summary })).toBeVisible();
      expect(await shown(page, summary)).toBe(0);
      await page.clock.fastForward(6 * MINUTE);
      await expect(waiting).toBeVisible();
      await expect.poll(() => shown(page, summary)).toBe(1);

      await page.setViewportSize({ width: 360, height: 740 });
      expect(await center(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await center(page).getByRole('button', { name: `Dismiss: ${summary}` }).click();
      await expect(center(page)).toHaveCount(0);
      await bell(page).click();
      const history = center(page).getByRole('list', { name: 'Reminder history' });
      await expect(history).toContainText(summary);
      await center(page).getByRole('button', { name: 'Clear history' }).click();
      await expect(center(page)).toContainText('No past reminders.');
      await center(page).getByRole('button', { name: 'Close reminder center' }).click();
      await expect(bell(page)).toBeFocused();
    } finally {
      await removeTask(page, summary);
    }
  });

  test('drops the snooze of a completed task', async ({ page }) => {
    const summary = `Finish ${crypto.randomUUID().slice(0, 8)}`;
    const start = new Date(Date.now() + 86_400_000);
    start.setUTCHours(8, 0, 0, 0);
    try {
      await createTask(page, { summary, due: new Date(start.getTime() + 5 * MINUTE).toISOString(), reminderMinutes: [0] });
      await stubNotifications(page);
      await page.clock.install({ time: start });
      await page.goto('/');
      const row = page.getByRole('group', { name: summary });
      await expect(row).toBeVisible();
      await page.clock.fastForward(6 * MINUTE);
      await center(page).getByRole('button', { name: `Snooze for 5 min: ${summary}` }).click();
      const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/api/todos/'));
      await row.getByLabel('Mark task complete').click();
      expect((await saved).status()).toBe(200);
      await bell(page).click();
      await expect(center(page).getByRole('list', { name: 'Reminder history' })).toContainText(summary);
      await expect(center(page).getByRole('list', { name: 'Snoozed' })).toHaveCount(0);
      await page.clock.fastForward(6 * MINUTE);
      expect(await shown(page, summary)).toBe(1);
    } finally {
      await removeTask(page, summary);
    }
  });

  test('prefills default reminders in new items without making an untouched form dirty', async ({ page }) => {
    const summary = `Default ${crypto.randomUUID().slice(0, 8)}`;
    const prompts: string[] = [];
    page.on('dialog', (dialog) => {
      prompts.push(dialog.message());
      void dialog.accept();
    });
    try {
      await page.goto('/');
      await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
      await bell(page).click();
      await center(page).getByText('Default reminders').click();
      await center(page).getByLabel('Add reminder: Timed events').selectOption({ label: '10 minutes before' });
      await center(page).getByLabel('Add reminder: All-day events').selectOption({ label: '1 day before' });
      await center(page).getByLabel('Add reminder: Tasks').selectOption({ label: '1 hour before' });
      await center(page).getByRole('button', { name: 'Close reminder center' }).click();

      await page.getByRole('button', { name: 'New event' }).first().click();
      const modal = page.getByRole('dialog');
      const items = modal.getByRole('list', { name: 'Reminders' }).getByRole('listitem');
      await expect(items).toHaveText(['10 minutes before']);
      await modal.getByRole('button', { name: 'Cancel' }).click();
      await expect(modal).toBeHidden();
      expect(prompts).toEqual([]);
      await page.getByRole('button', { name: 'New event' }).first().click();
      await modal.getByLabel('All-day event').check();
      await expect(items).toHaveText(['1 day before']);
      await modal.getByRole('button', { name: 'Cancel' }).click();
      await expect(modal).toBeHidden();

      const list = page.getByRole('complementary', { name: 'Task list' });
      const taskCalendar = list.getByLabel('Task calendar');
      if (await taskCalendar.count()) await taskCalendar.selectOption(calendarId);
      await list.getByPlaceholder('Add a task...').fill(summary);
      await expect(list.getByRole('list', { name: 'Reminders of the new task' })).toHaveCount(0);
      await list.getByLabel('Deadline of the new task').fill('2030-01-10');
      await expect(list.getByRole('list', { name: 'Reminders of the new task' })).toContainText('1 hour before');
      const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/todos'));
      await list.getByLabel('Add task').click();
      expect((await created).status()).toBe(201);
      expect(await findTask(page, summary)).toMatchObject({ dueIsAllDay: true, reminderMinutes: [60] });
    } finally {
      await removeTask(page, summary);
    }
  });
});
