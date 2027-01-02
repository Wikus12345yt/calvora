import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

test.use({ ...browserOptions, viewport: { width: 1360, height: 850 } });

// Wait for the write itself: optimistic DOM changes alone are not proof of persistence.
async function write(page: Page, method: string, path: string, click: () => Promise<void>) {
  const response = page.waitForResponse(r => r.request().method() === method &&
    new URL(r.url()).pathname.startsWith(`/api/${path}`));
  await click();
  expect((await response).status()).toBe(method === 'POST' ? 201 : 200);
}

test.describe('tasks and search', () => {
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
  async function findTask(page: Page, uid: string) {
    const { todos } = await (await page.request.get('/api/todos', { params: { status: 'all' } })).json();
    return todos.find((todo: { uid: string }) => todo.uid === uid);
  }
  async function removeTasks(page: Page, uids: string[]) {
    for (const uid of uids) {
      await page.request.delete(`/api/todos/${encodeURIComponent(uid)}`, { params: { calendarId } });
    }
  }

  test('Agenda groups overdue and due tasks, completes them and schedules without dragging', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-13T10:00:00Z'));
    const id = crypto.randomUUID().slice(0, 8);
    const uids: string[] = [];
    let eventUid: string | undefined;
    try {
      uids.push(await createTask(page, { summary: `Late ${id}`, due: '2027-01-10T00:00:00.000Z', dueIsAllDay: true }));
      uids.push(await createTask(page, { summary: `Allday ${id}`, due: '2027-01-14T00:00:00.000Z', dueIsAllDay: true }));
      // 00:30 on January 15 in Warsaw.
      uids.push(await createTask(page, { summary: `Night ${id}`, due: '2027-01-14T23:30:00.000Z' }));
      await page.goto('/');
      await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
      await page.keyboard.press('a');
      const main = page.getByRole('main');
      const section = (heading: string) => main.locator('section')
        .filter({ has: page.getByRole('heading', { name: heading }) });
      await expect(section('Overdue').getByText(`Late ${id}`, { exact: true })).toBeVisible();
      await expect(section('Thursday, January 14').getByText(`Allday ${id}`, { exact: true })).toBeVisible();
      await expect(section('Friday, January 15').getByRole('listitem').filter({ hasText: `Night ${id}` }))
        .toContainText('00:30');

      await write(page, 'PATCH', 'todos/', () =>
        main.getByRole('checkbox', { name: `Completed: Allday ${id}` }).click());
      expect(await findTask(page, uids[1]!)).toMatchObject({ status: 'COMPLETED', percentComplete: 100 });
      await expect(main.getByRole('checkbox', { name: `Completed: Allday ${id}` })).toBeChecked();

      const scheduled = page.waitForResponse(r => r.url().endsWith('/time-block'));
      await main.getByRole('button', { name: `Schedule Late ${id}` }).click();
      const response = await scheduled;
      expect(response.status()).toBe(201);
      const { event, occurrence } = await response.json();
      eventUid = event.uid;
      expect(occurrence.startUtcMs).toBe(Date.parse('2027-01-13T10:30:00Z'));
      await expect(section('January 13').getByRole('button').filter({ hasText: `Late ${id}` })).toBeVisible();

      await page.getByRole('button', { name: 'Next period' }).click();
      await expect(main.getByText(`Late ${id}`)).toHaveCount(0);
      await page.getByRole('button', { name: 'Previous period' }).click();
      await expect(section('Overdue').getByText(`Late ${id}`, { exact: true })).toBeVisible();
    } finally {
      if (eventUid) await page.request.delete(`/api/events/${encodeURIComponent(eventUid)}`, { params: { calendarId } });
      await removeTasks(page, uids);
    }
  });

  test('edits priority, categories and progress, then filters and sorts tasks', async ({ page }) => {
    const id = crypto.randomUUID().slice(0, 8);
    const uids: string[] = [];
    try {
      uids.push(await createTask(page, { summary: `Alpha ${id}`, due: '2020-01-10T10:00:00.000Z', categories: ['a, b'] }));
      uids.push(await createTask(page, { summary: `Beta ${id}` }));
      await page.goto('/');
      const list = page.getByRole('complementary', { name: 'Task list' });
      const rows = list.getByRole('group').filter({ hasText: id });
      const save = async (summary: string, edit: () => Promise<void>) => {
        await list.getByRole('group', { name: summary }).getByLabel('Edit task').click();
        await edit();
        const request = page.waitForRequest(r => r.method() === 'PATCH' && r.url().includes('/api/todos/'));
        await write(page, 'PATCH', 'todos/', () => list.getByRole('button', { name: 'Save', exact: true }).click());
        await expect(list.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
        return (await request).postDataJSON() as Record<string, unknown>;
      };

      const sent = await save(`Beta ${id}`, async () => {
        await list.getByRole('combobox', { name: 'Priority' }).selectOption({ label: 'High' });
        await list.getByLabel('Percent complete').fill('40');
        await list.getByLabel('Categories, separated by commas').fill('home, garden');
      });
      expect(Object.keys(sent).sort()).toEqual(['calendarId', 'categories', 'etag', 'percentComplete', 'priority']);
      expect(await findTask(page, uids[1]!)).toMatchObject({
        priority: 1, percentComplete: 40, status: 'IN-PROCESS', categories: ['home', 'garden'],
      });
      await save(`Alpha ${id}`, async () => {
        await expect(list.getByLabel('Categories, separated by commas')).toHaveValue('a\\, b');
        await list.getByLabel('Categories, separated by commas').fill('');
      });
      expect((await findTask(page, uids[0]!)).categories).toEqual([]);

      await expect(rows).toHaveText([new RegExp(`Alpha ${id}`), new RegExp(`Beta ${id}`)]);
      await list.getByLabel('Sort tasks').selectOption('priority');
      await expect(rows).toHaveText([new RegExp(`Beta ${id}`), new RegExp(`Alpha ${id}`)]);
      await list.getByRole('button', { name: 'Overdue', exact: true }).click();
      await expect(rows).toHaveText([new RegExp(`Alpha ${id}`)]);
    } finally {
      await removeTasks(page, uids);
    }
  });

  test('search filters by operators and fields and loads further pages at 360 px', async ({ page }) => {
    const id = crypto.randomUUID().slice(0, 8);
    const uids: string[] = [];
    try {
      for (let i = 0; i < 32; i++) {
        uids.push(await createTask(page, {
          summary: `Item ${i} ${id}`, due: `2020-01-${String(i % 28 + 1).padStart(2, '0')}T00:00:00.000Z`, dueIsAllDay: true,
        }));
      }
      await page.setViewportSize({ width: 360, height: 740 });
      await page.goto('/');
      await page.getByRole('button', { name: 'Search events and tasks' }).click();
      const search = page.getByRole('dialog', { name: 'Search events and tasks' });
      const input = search.getByRole('combobox', { name: 'Search events and tasks' });
      const options = search.getByRole('option').filter({ hasText: id });
      await input.fill(id);
      await expect(options).toHaveCount(30);
      await search.getByRole('button', { name: 'Load more' }).click();
      await expect(options).toHaveCount(32);
      await expect(search.getByRole('button', { name: 'Load more' })).toHaveCount(0);

      await input.fill(`${id} type:task status:overdue after:2020-01-28 calendar:"Calvora Dev"`);
      await expect(options).toHaveCount(1);
      await expect(options).toContainText('2020-01-28');
      await input.fill(`${id} type:event`);
      await expect(search.getByRole('status')).toContainText('No matching');
      await input.fill(`${id} type:note`);
      await expect(search.getByRole('status')).toContainText('type:note');

      await input.fill(id);
      await search.getByText('Filters and sorting').click();
      await search.getByLabel('From date').fill('2020-01-27');
      await search.getByLabel('To date').fill('2020-01-28');
      await search.getByLabel('Sort by').selectOption('date');
      await expect(options).toHaveCount(2);
      await expect(options.first()).toContainText('2020-01-27');
      expect(await search.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    } finally {
      await removeTasks(page, uids);
    }
  });
});
