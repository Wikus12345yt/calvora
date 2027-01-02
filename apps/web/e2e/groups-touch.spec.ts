import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

test.use(browserOptions);

const dav = 'http://radicale:5232';
const headers = { Authorization: `Basic ${btoa('testuser:testpass')}` };
const phone = { hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } };

interface Calendar { id: string; href: string; displayName: string; visible: boolean }

test.describe('calendar groups, permissions, swipes and installation', () => {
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

  const isVisible = async (page: Page, id: string) => (await calendars(page)).find(item => item.id === id)?.visible;

  test.describe('desktop', () => {
    test.use({ viewport: { width: 1360, height: 850 } });

    test('creates, fills, collapses, hides, renames and removes a group', async ({ page }) => {
      const suffix = crypto.randomUUID().slice(0, 8);
      const names = [`First ${suffix}`, `Second ${suffix}`] as const;
      const before = await calendars(page);
      const added: Calendar[] = [];
      try {
        for (const displayName of names) {
          const created = await page.request.post('/api/calendars', { data: { displayName } });
          expect(created.status()).toBe(201);
          added.push((await created.json() as { calendar: Calendar }).calendar);
        }
        await page.goto('/');
        const sidebar = page.getByRole('complementary', { name: 'Calendar settings' });
        const group = sidebar.getByRole('region', { name: 'Work', exact: true });
        const other = sidebar.getByRole('region', { name: 'Other calendars' });
        const picker = sidebar.getByRole('combobox', { name: 'Group', exact: true });
        await expect(sidebar.getByLabel(`Toggle ${names[0]}`)).toBeVisible();
        await expect(other).toHaveCount(0);

        const newGroup = sidebar.getByRole('button', { name: 'New group' });
        const groupName = sidebar.getByRole('textbox', { name: 'Group name' });
        await sidebar.getByRole('button', { name: `Options for ${names[0]}` }).click();
        await newGroup.click();
        await groupName.press('Escape');
        await expect(groupName).toHaveCount(0);
        await expect(newGroup).toBeFocused();
        await newGroup.press('Enter');
        await expect(groupName).toBeFocused();
        await groupName.fill('Work');
        await groupName.press('Enter');
        await expect(group.getByRole('listitem')).toHaveCount(1);
        await expect(other.getByLabel('Toggle Calvora Dev')).toBeVisible();
        await expect(picker).toBeFocused();

        await sidebar.getByRole('button', { name: `Options for ${names[1]}` }).click();
        await picker.selectOption({ label: 'Work' });
        await expect(group.getByRole('listitem')).toHaveCount(2);

        // Moving by keyboard stays inside the group.
        const up = group.getByRole('button', { name: `Move ${names[1]} up` });
        const down = group.getByRole('button', { name: `Move ${names[1]} down` });
        const first = group.getByRole('listitem').first();
        if (await up.getAttribute('aria-disabled') === 'false') {
          await up.press('Enter');
          await expect(up).toBeFocused();
        }
        await expect(first).toContainText(names[1]);
        await expect(up).toHaveAttribute('aria-disabled', 'true');
        await down.press('Enter');
        await expect(first).toContainText(names[0]);
        await expect(down).toBeFocused();
        await expect(down).toHaveAttribute('aria-disabled', 'true');
        await expect(sidebar.getByText(`${names[1]}: position 2 of 2`)).toBeAttached();

        const toggle = group.getByRole('button', { name: 'Show or hide group Work' });
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        for (const { id } of added) await expect.poll(() => isVisible(page, id)).toBe(false);
        await expect(other.getByLabel('Toggle Calvora Dev'))
          .toHaveAttribute('aria-pressed', String(before.find(item => item.displayName === 'Calvora Dev')!.visible));
        await group.getByLabel(`Toggle ${names[0]}`).click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'mixed');
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        for (const { id } of added) await expect.poll(() => isVisible(page, id)).toBe(true);

        await sidebar.getByLabel('New events go to').selectOption({ label: names[0] });
        const collapse = group.getByRole('button', { name: 'Work', exact: true });
        await collapse.click();
        await expect(collapse).toHaveAttribute('aria-expanded', 'false');
        await page.reload();
        await expect(collapse).toHaveAttribute('aria-expanded', 'false');
        await expect(group.getByRole('listitem')).toHaveCount(0);
        await expect(sidebar.getByLabel('New events go to')).toHaveValue(added[0]!.id);

        await group.getByRole('button', { name: 'Rename group Work' }).click();
        await groupName.fill('Home');
        await groupName.press('Enter');
        const renamed = sidebar.getByRole('region', { name: 'Home', exact: true });
        await expect(renamed.getByRole('button', { name: 'Rename group Home' })).toBeFocused();
        await renamed.getByRole('button', { name: 'Remove group Home, keep its calendars' }).click();
        await expect(renamed).toHaveCount(0);
        await expect(other).toHaveCount(0);
        for (const name of names) await expect(sidebar.getByLabel(`Toggle ${name}`)).toBeVisible();
      } finally {
        for (const item of before) await page.request.patch(`/api/calendars/${item.id}`, { data: { visible: item.visible } });
        for (const { href } of added) expect((await page.request.delete(`${dav}${href}`, { headers })).ok()).toBe(true);
        expect((await page.request.post('/api/sync', { data: { forceFull: true } })).status()).toBe(200);
      }
    });

    test('does not change the period when dragging with a mouse', async ({ page }) => {
      await page.goto('/');
      const title = page.getByRole('heading', { level: 1 });
      const before = await title.innerText();
      const box = (await page.getByRole('main').boundingBox())!;
      await page.mouse.move(box.x + box.width - 100, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 100, box.y + 20, { steps: 5 });
      await page.mouse.up();
      await expect(title).toHaveText(before);
    });
  });

  test.describe('phone', () => {
    test.use(phone);

    /** Sends real touches, so the browser also scrolls and cancels as it does for a finger. */
    async function touch(page: Page, points: Array<[number, number]>, fingers = 1, rest = false) {
      const client = await page.context().newCDPSession(page);
      const at = ([x, y]: [number, number]) =>
        Array.from({ length: fingers }, (_, id) => ({ x, y: y + id * 80, id }));
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(points[0]!) });
      for (const point of points.slice(1)) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(point) });
      }
      if (rest) {
        // Chromium drops the next tap after an instant fling on a touch-action: none element.
        await page.waitForTimeout(300);
        const [x, y] = points.at(-1)!;
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at([x + 1, y]) });
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await client.detach();
    }

    const line = (from: number, to: number, y: number): Array<[number, number]> =>
      [0, 1, 2, 3, 4].map(step => [from + (to - from) * step / 4, y]);

    async function openView(page: Page, view: string) {
      await page.getByRole('group', { name: 'Calendar view' }).getByRole('button', { name: view, exact: true }).tap();
      await expect(page.getByRole('button', { name: view, exact: true, pressed: true })).toBeVisible();
      // The top of the calendar area has no draggable events.
      return (await page.getByRole('main').boundingBox())!.y + 15;
    }

    test('swipes between periods in every view', async ({ page }) => {
      await page.goto('/');
      const title = page.getByRole('heading', { level: 1 });
      const grid = page.locator('[data-time-grid]');
      for (const view of ['Day', 'Month', 'Agenda', 'Week']) {
        const y = await openView(page, view);
        const before = await title.innerText();
        if (view === 'Week') {
          await grid.evaluate(el => { el.scrollLeft = 0; });
          await touch(page, line(300, 60, y));
          await expect.poll(() => grid.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
          await expect(title).toHaveText(before);
          await grid.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        }
        await touch(page, line(300, 60, y));
        await expect(title, view).not.toHaveText(before);
        if (view === 'Week') await grid.evaluate(el => { el.scrollLeft = 0; });
        await touch(page, line(60, 300, y));
        await expect(title, view).toHaveText(before);
      }
    });

    test('ignores scrolling, two fingers, screen edges, events and dialogs', async ({ page }) => {
      await page.clock.setFixedTime(new Date('2027-03-10T08:00:00+01:00'));
      const calendar = (await calendars(page)).find(item => item.displayName === 'Calvora Dev')!;
      const summary = `Swipe ${crypto.randomUUID().slice(0, 8)}`;
      const created = await page.request.post('/api/events', { data: {
        calendarId: calendar.id, summary, timezone: 'Europe/Warsaw',
        start: '2027-03-10T09:00:00.000Z', end: '2027-03-10T10:00:00.000Z',
      } });
      expect(created.status()).toBe(201);
      const { event } = await created.json() as { event: { uid: string } };
      try {
        await page.goto('/');
        const title = page.getByRole('heading', { level: 1 });
        const y = await openView(page, 'Day');
        const before = await title.innerText();
        await touch(page, [[250, y + 250], [245, y + 200], [240, y + 150], [150, y + 150], [60, y + 150]]);
        await touch(page, line(300, 60, y), 2);
        await touch(page, line(5, 300, y));
        await touch(page, line(355, 60, y));
        const item = page.getByRole('main').getByRole('button').filter({ hasText: summary });
        await item.scrollIntoViewIfNeeded();
        const box = (await item.boundingBox())!;
        await touch(page, line(300, 100, box.y + box.height / 2), 1, true);
        await expect(title).toHaveText(before);

        await page.getByRole('button', { name: 'Open calendars' }).tap();
        const drawer = page.getByRole('dialog', { name: 'Calendars', exact: true });
        await expect(drawer).toBeVisible();
        await touch(page, line(260, 60, 300));
        await expect(drawer).toBeVisible();
        await expect(title).toHaveText(before);
      } finally {
        await page.request.delete(`/api/events/${event.uid}`, { params: { calendarId: calendar.id } });
      }
    });

    test('labels limited calendars and explains why they cannot be edited', async ({ page }) => {
      // Simulate discovery results without changing the DAV collections.
      await page.route('**/api/calendars', async route => {
        const response = await route.fetch();
        const body = await response.json() as { calendars: Calendar[] };
        await route.fulfill({ response, json: { calendars: body.calendars.map(item =>
          item.displayName === 'Calvora Dev' ? { ...item, readOnly: true, supportsVtodo: false } : item) } });
      });
      await page.goto('/');
      await page.getByRole('button', { name: 'Open calendars' }).tap();
      const drawer = page.getByRole('dialog', { name: 'Calendars', exact: true });
      const row = drawer.getByRole('listitem').filter({ has: page.getByLabel('Toggle Calvora Dev') });
      await expect(row.getByText('Read-only · Events only')).toBeVisible();
      await row.getByRole('button', { name: 'Options for Calvora Dev' }).tap();
      await expect(row.getByText(/can only read this calendar/)).toBeVisible();
      await row.getByRole('button', { name: 'New group' }).tap();
      await row.getByRole('textbox', { name: 'Group name' }).fill('A rather long group name that has to be shortened');
      // Escape leaves the form, not the drawer.
      await page.keyboard.press('Escape');
      await expect(drawer).toBeVisible();
      await row.getByRole('button', { name: 'New group' }).tap();
      await row.getByRole('textbox', { name: 'Group name' }).fill('A rather long group name that has to be shortened');
      await row.getByRole('button', { name: 'Save' }).tap();
      await expect(drawer.getByRole('region', { name: /^A rather long/ }).getByRole('listitem')).toHaveCount(1);
      expect(await drawer.getByRole('complementary').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
    });

    test('offers installation through the browser prompt', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('button', { name: 'Open calendars' }).tap();
      const install = page.getByRole('region', { name: 'Install app' });
      await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
      const offer = () => page.evaluate(() => {
        window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
          prompt: async () => { document.body.dataset.prompted = 'yes'; },
        }));
      });
      await offer();
      await expect(install).toContainText('no offline mode');
      await install.getByRole('button', { name: 'Install Calvora' }).tap();
      await expect(page.locator('body')).toHaveAttribute('data-prompted', 'yes');
      await expect(install).toHaveCount(0);
      await offer();
      await install.getByRole('button', { name: 'Hide install suggestion' }).tap();
      await expect(install).toHaveCount(0);
      await page.reload();
      await page.getByRole('button', { name: 'Open calendars' }).tap();
      await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
      await offer();
      await expect(install).toHaveCount(0);
    });

    test.describe('iOS Safari', () => {
      test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });

      test('explains how to add the app to the Home Screen', async ({ page }) => {
        await page.goto('/');
        await page.getByRole('button', { name: 'Open calendars' }).tap();
        const install = page.getByRole('region', { name: 'Install app' });
        await expect(install).toContainText('tap Share, then Add to Home Screen');
        await install.getByRole('button', { name: 'Hide install suggestion' }).tap();
        await page.reload();
        await page.getByRole('button', { name: 'Open calendars' }).tap();
        await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
        await expect(install).toHaveCount(0);
      });
    });
  });
});
