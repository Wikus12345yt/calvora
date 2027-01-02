import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

test.use({ ...browserOptions, viewport: { width: 1360, height: 850 } });

const NOW = new Date('2027-03-10T10:00:00Z'); // Wednesday
const RANGE = { start: '2027-03-01T00:00:00Z', end: '2027-07-01T00:00:00Z' };

interface Occurrence {
  uid: string; calendarId: string; summary: string; start: string; startUtcMs: number; endUtcMs: number;
  rrule: string | null; location: string | null;
}

// One login for the whole file, as in event-editor.spec.ts.
let session: BrowserContext;
test.beforeAll(async ({ browser }) => {
  session = await signIn(browser);
});
test.beforeEach(async ({ context, page }) => {
  await context.addCookies(await session.cookies());
  await page.clock.setFixedTime(NOW);
});
test.afterAll(async () => {
  if (!session) return;
  await session.request.post('/api/auth/logout');
  await session.close();
});

async function devCalendar(page: Page): Promise<string> {
  const { calendars } = await (await page.request.get('/api/calendars')).json();
  return calendars.find((c: { displayName: string }) => c.displayName === 'Calvora Dev').id;
}

async function find(page: Page, summary: string): Promise<Occurrence[]> {
  const response = await page.request.get('/api/events', {
    params: { ...RANGE, tz: 'Europe/Warsaw', calendarIds: await devCalendar(page) },
  });
  return (await response.json()).occurrences.filter((o: Occurrence) => o.summary === summary);
}

/** Monday 8 March to Friday 12 March, 13:00 in Warsaw. */
async function create(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post('/api/events', { data: {
    calendarId: await devCalendar(page), timezone: 'Europe/Warsaw',
    start: '2027-03-08T12:00:00Z', end: '2027-03-08T13:00:00Z', rrule: 'FREQ=DAILY;COUNT=5', ...data,
  } });
  expect(response.status()).toBe(201);
}

async function cleanUp(page: Page, ...summaries: string[]) {
  for (const summary of summaries) {
    for (const uid of new Set((await find(page, summary)).map(o => o.uid))) {
      await page.request.delete(`/api/events/${encodeURIComponent(uid)}`, { params: { calendarId: await devCalendar(page) } });
    }
  }
}

const on = (page: Page, day: string, summary: string) =>
  page.locator(`[data-grid-date="${day}"] [data-event-id]`).filter({ hasText: summary });

async function open(page: Page, day: string, summary: string) {
  await page.goto('/');
  await on(page, day, summary).click();
  const modal = page.getByRole('dialog', { name: 'Edit event' });
  await expect(modal.getByPlaceholder('Add title')).toHaveValue(summary);
  return modal;
}

/** Clicks and returns the request the editor sent. */
async function sent(page: Page, method: string, button: Locator) {
  const request = page.waitForRequest(r => r.method() === method && new URL(r.url()).pathname.startsWith('/api/events'));
  await button.click();
  const response = await (await request).response();
  expect(response!.ok()).toBe(true);
  return request;
}

const unique = (name: string) => `${name} ${crypto.randomUUID().slice(0, 8)}`;
const days = (occurrences: Occurrence[]) => occurrences.map(o => o.start.slice(5, 16));

test('changes this and following events in a new series', async ({ page }) => {
  const summary = unique('Split');
  try {
    await create(page, { summary });
    const modal = await open(page, '2027-03-10', summary);
    await expect(modal.getByRole('button', { name: 'This event', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await modal.getByRole('button', { name: 'Entire series', exact: true }).click();
    await expect(modal.getByLabel('Number of events')).toHaveValue('5');
    await modal.getByRole('button', { name: 'This and following', exact: true }).click();
    await expect(modal.getByLabel('Number of events')).toHaveValue('3');
    await expect(modal.getByRole('list', { name: 'First dates' }).getByRole('listitem')).toHaveText([/Mar 10/, /Mar 11/, /Mar 12/]);

    await modal.getByPlaceholder('Add location or meeting link').fill('Room 3');
    await modal.locator('input[type=datetime-local]').first().fill('2027-03-10T15:00');
    await modal.locator('input[type=datetime-local]').last().fill('2027-03-10T16:30');
    let question = '';
    page.once('dialog', dialog => {
      question = dialog.message();
      void dialog.accept();
    });
    const body = (await sent(page, 'PATCH', modal.getByRole('button', { name: 'Save Changes' }))).postDataJSON();
    expect(question).toContain('2027-03-10 13:00, 2027-03-11 13:00');
    expect(question).not.toContain('2027-03-09');
    expect(body).toMatchObject({ scope: 'following', recurrenceId: '2027-03-10T12:00:00.000Z', location: 'Room 3' });
    expect(body).not.toHaveProperty('rrule');
    expect(body).not.toHaveProperty('summary');
    await expect(modal).toBeHidden();

    const found = await find(page, summary);
    expect(days(found)).toEqual(['03-08T13:00', '03-09T13:00', '03-10T15:00', '03-11T15:00', '03-12T15:00']);
    expect(found.map(o => o.location)).toEqual([null, null, 'Room 3', 'Room 3', 'Room 3']);
    expect(new Set(found.map(o => o.uid)).size).toBe(2);
    expect(found.map(o => o.rrule)).toEqual([...Array(2).fill('FREQ=DAILY;COUNT=2'), ...Array(3).fill('FREQ=DAILY;COUNT=3')]);
  } finally {
    await cleanUp(page, summary);
  }
});

test('changing only the scope neither asks about unsaved changes nor splits the series', async ({ page }) => {
  const summary = unique('Untouched');
  try {
    await create(page, { summary });
    const modal = await open(page, '2027-03-10', summary);
    await modal.getByRole('button', { name: 'This and following', exact: true }).click();
    await modal.getByRole('button', { name: 'Save Changes' }).click();
    await expect(modal).toBeHidden();
    expect(new Set((await find(page, summary)).map(o => o.uid)).size).toBe(1);
  } finally {
    await cleanUp(page, summary);
  }
});

test('deletes this and following events after confirmation', async ({ page }) => {
  const summary = unique('Ending');
  try {
    await create(page, { summary });
    const modal = await open(page, '2027-03-10', summary);
    await modal.getByRole('button', { name: 'This and following', exact: true }).click();
    const button = modal.getByRole('button', { name: 'Delete this and following' });
    page.once('dialog', dialog => dialog.dismiss());
    await button.click();
    expect(await find(page, summary)).toHaveLength(5);
    page.once('dialog', dialog => dialog.accept());
    await sent(page, 'DELETE', button);
    await expect(modal).toBeHidden();
    await expect(on(page, '2027-03-09', summary)).toBeVisible();
    await expect(on(page, '2027-03-10', summary)).toHaveCount(0);
    expect(days(await find(page, summary))).toEqual(['03-08T13:00', '03-09T13:00']);
  } finally {
    await cleanUp(page, summary);
  }
});

test('explains a refused split in the editor', async ({ page }) => {
  const summary = unique('Refused');
  try {
    await create(page, { summary });
    await page.route('**/api/events/*', route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 409, json: { error: { code: 'SPLIT_CHANGED',
        message: 'The series changed on the server. Nothing was saved. Synchronize and try again.' } } })
      : route.fallback());
    const modal = await open(page, '2027-03-10', summary);
    await modal.getByRole('button', { name: 'This and following', exact: true }).click();
    await modal.getByPlaceholder('Add location or meeting link').fill('Room 4');
    await modal.getByRole('button', { name: 'Save Changes' }).click();
    await expect(modal.getByRole('alert')).toContainText('Nothing was saved.');
    await expect(modal.getByPlaceholder('Add location or meeting link')).toHaveValue('Room 4');
  } finally {
    await page.unrouteAll();
    await cleanUp(page, summary);
  }
});

test('copies a focused event and pastes it on another day only after confirmation', async ({ page }) => {
  const summary = unique('Copied');
  const copy = `${summary} copy`;
  try {
    await create(page, { summary, end: '2027-03-08T13:30:00Z', location: 'Room 5' });
    await page.goto('/');
    await on(page, '2027-03-10', summary).focus();
    await page.keyboard.press('ControlOrMeta+c');
    await expect(page.getByText(`Copied "${summary}".`)).toBeVisible();

    // The day of the focused event wins over the selected day.
    await on(page, '2027-03-12', summary).focus();
    await page.keyboard.press('ControlOrMeta+v');
    const modal = page.getByRole('dialog', { name: 'Create event' });
    await expect(modal.locator('input[type=datetime-local]').first()).toHaveValue('2027-03-12T13:00');
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal).toBeHidden();
    expect(await find(page, summary)).toHaveLength(5);

    await page.keyboard.press('j');
    await expect(page.locator('[data-grid-date="2027-03-17"]')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(modal.locator('input[type=datetime-local]').first()).toHaveValue('2027-03-17T13:00');
    await expect(modal.locator('input[type=datetime-local]').last()).toHaveValue('2027-03-17T14:30');
    await expect(modal.getByRole('combobox', { name: 'Recurrence' })).toHaveValue('none');
    await expect(modal.getByPlaceholder('Add title')).toHaveValue(summary);
    await modal.getByPlaceholder('Add title').fill(copy);
    await sent(page, 'POST', modal.getByRole('button', { name: 'Create Event' }));
    await expect(modal).toBeHidden();
    expect(await find(page, copy)).toMatchObject([{ location: 'Room 5', rrule: null, startUtcMs: Date.UTC(2027, 2, 17, 12) }]);
  } finally {
    await cleanUp(page, summary, copy);
  }
});

test('copies from the editor and leaves text fields and selected text to the browser', async ({ page }) => {
  const summary = unique('Button');
  try {
    await create(page, { summary, rrule: null });
    await page.goto('/');
    await expect(on(page, '2027-03-08', summary)).toBeVisible();
    const dialogs = page.getByRole('dialog', { name: 'Create event' });
    // Nothing was copied yet.
    await page.keyboard.press('ControlOrMeta+v');
    await expect(dialogs).toHaveCount(0);

    await on(page, '2027-03-08', summary).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Copy event' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'qa-input';
      const text = document.createElement('p');
      text.id = 'qa-text';
      text.textContent = 'Selected text';
      document.body.append(input, text);
      (window as unknown as { prevented: boolean[] }).prevented = [];
      window.addEventListener('keydown', e => {
        if (e.key === 'v') (window as unknown as { prevented: boolean[] }).prevented.push(e.defaultPrevented);
      });
    });
    await page.locator('#qa-input').focus();
    await page.keyboard.press('ControlOrMeta+v');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      getSelection()!.selectAllChildren(document.querySelector('#qa-text')!);
    });
    await page.keyboard.press('ControlOrMeta+v');
    expect(await page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented)).toEqual([false, false]);
    await expect(dialogs).toHaveCount(0);

    await page.evaluate(() => getSelection()!.removeAllRanges());
    await page.keyboard.press('ControlOrMeta+v');
    await expect(dialogs.locator('input[type=datetime-local]').first()).toHaveValue('2027-03-10T13:00');
    await dialogs.getByRole('button', { name: 'Cancel' }).click();
    expect(await find(page, summary)).toHaveLength(1);
  } finally {
    await cleanUp(page, summary);
  }
});

test('shows all three scopes on a 360 px wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const summary = unique('Narrow');
  try {
    await create(page, { summary });
    const modal = await open(page, '2027-03-10', summary);
    for (const name of ['This event', 'Entire series', 'This and following']) {
      await modal.getByRole('button', { name, exact: true }).click();
      expect(await modal.locator('form').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    await expect(modal.getByRole('button', { name: 'Delete this and following' })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Copy occurrence' })).toBeVisible();
  } finally {
    await cleanUp(page, summary);
  }
});
