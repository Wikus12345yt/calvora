import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { browserOptions, signIn } from './session';

test.use(browserOptions);

const NOW = new Date('2027-03-10T10:00:00Z'); // Wednesday
const RANGE = { start: '2027-03-01T00:00:00Z', end: '2027-07-01T00:00:00Z' };

interface Occurrence {
  uid: string; calendarId: string; summary: string; start: string; startUtcMs: number; rrule: string | null;
  location: string | null; description: string | null; reminderMinutes: number[];
}

// One login for the whole file, as in calendar.spec.ts.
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

async function calendars(page: Page): Promise<Array<{ id: string; displayName: string; readOnly: boolean; supportsVevent: boolean }>> {
  return (await (await page.request.get('/api/calendars')).json()).calendars;
}

async function devCalendar(page: Page) {
  return (await calendars(page)).find(c => c.displayName === 'Calvora Dev')!.id;
}

async function find(page: Page, summary: string): Promise<Occurrence[]> {
  const ids = (await calendars(page)).map(c => c.id).join(',');
  const response = await page.request.get('/api/events', { params: { ...RANGE, tz: 'Europe/Warsaw', calendarIds: ids } });
  return (await response.json()).occurrences.filter((o: Occurrence) => o.summary === summary);
}

async function create(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post('/api/events', { data: {
    calendarId: await devCalendar(page), timezone: 'Europe/Warsaw',
    start: '2027-03-10T12:00:00Z', end: '2027-03-10T13:00:00Z', ...data,
  } });
  expect(response.status()).toBe(201);
}

async function cleanUp(page: Page, ...summaries: string[]) {
  for (const summary of summaries) {
    const copies = new Map((await find(page, summary)).map(o => [`${o.calendarId} ${o.uid}`, o]));
    for (const { uid, calendarId } of copies.values()) {
      await page.request.delete(`/api/events/${encodeURIComponent(uid)}`, { params: { calendarId } });
    }
  }
}

async function open(page: Page, summary: string) {
  await page.goto('/');
  await page.getByRole('main').getByText(summary, { exact: true }).first().click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByPlaceholder('Add title')).toHaveValue(summary);
  return modal;
}

/** Clicks and returns the body the editor sent. */
async function sent(page: Page, method: string, button: Locator) {
  const request = page.waitForRequest(r => r.method() === method && new URL(r.url()).pathname.startsWith('/api/events'));
  await button.click();
  const response = await (await request).response();
  expect(response!.ok()).toBe(true);
  return (await request).postDataJSON();
}

const unique = (name: string) => `${name} ${crypto.randomUUID().slice(0, 8)}`;

test('builds monthly and weekly rules with a preview', async ({ page }) => {
  const summary = unique('Rules');
  try {
    await page.goto('/');
    await expect(page.getByLabel('Toggle Calvora Dev')).toBeVisible();
    await page.keyboard.press('n');
    const modal = page.getByRole('dialog');
    await modal.getByRole('combobox', { name: 'Calendar', exact: true }).selectOption({ label: 'Calvora Dev' });
    await modal.getByPlaceholder('Add title').fill(summary);
    await modal.getByRole('combobox', { name: 'Recurrence' }).selectOption('MONTHLY');
    await modal.getByLabel('Repeat by').selectOption('position');
    await expect(modal.getByLabel('Position', { exact: true })).toHaveValue('2');
    await expect(modal.getByLabel('Weekday', { exact: true })).toHaveValue('WE');
    await modal.getByLabel('Position', { exact: true }).selectOption('-1');
    await modal.getByLabel('Weekday', { exact: true }).selectOption('FR');
    const dates = modal.getByRole('list', { name: 'First dates' }).getByRole('listitem');
    await expect(dates).toHaveText([/Mar 26/, /Apr 30/, /May 28/, /Jun 25/, /Jul 30/]);
    await expect(modal.getByText(/The start date does not match this rule/)).toBeVisible();

    await modal.getByLabel('Position', { exact: true }).selectOption('1');
    await modal.getByLabel('Weekday', { exact: true }).selectOption('WORKDAY');
    await expect(dates.first()).toHaveText(/Apr 1,/);

    await modal.getByRole('combobox', { name: 'Recurrence' }).selectOption('WEEKLY');
    const wednesday = modal.getByRole('button', { name: 'Wednesday' });
    await expect(wednesday).toHaveAttribute('aria-pressed', 'true');
    await modal.getByRole('button', { name: 'Friday' }).click();
    await modal.getByLabel('Repeat every (weeks)').fill('2');
    await modal.getByLabel('Series ends').selectOption('until');
    await modal.getByLabel('Last date (included)').fill('2027-03-26');
    await expect(dates).toHaveText([/Mar 10/, /Mar 12/, /Mar 24/, /Mar 26/]);
    const body = await sent(page, 'POST', modal.getByRole('button', { name: 'Create Event' }));
    expect(body.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,FR;UNTIL=20270326T225959Z');
    await expect(modal).toBeHidden();
    expect(await find(page, summary)).toHaveLength(4);
  } finally {
    await cleanUp(page, summary);
  }
});

test('keeps an unfamiliar rule and sends no rule unless it is edited', async ({ page }) => {
  const summary = unique('Custom');
  const rrule = 'FREQ=MONTHLY;COUNT=3;BYDAY=2WE,4WE';
  try {
    await create(page, { summary, rrule });
    const modal = await open(page, summary);
    await modal.getByRole('button', { name: 'Entire series', exact: true }).click();
    await expect(modal.getByRole('combobox', { name: 'Recurrence' })).toHaveValue('CUSTOM');
    await expect(modal.getByLabel('Custom RRULE')).toHaveValue(rrule);
    await modal.getByPlaceholder('Add location or meeting link').fill('Room 1');
    const body = await sent(page, 'PATCH', modal.getByRole('button', { name: 'Save Changes' }));
    expect(body).toMatchObject({ scope: 'all', location: 'Room 1' });
    expect(body).not.toHaveProperty('rrule');
    expect(body).not.toHaveProperty('start');
    await expect(modal).toBeHidden();
    expect((await find(page, summary))[0]!.rrule).toBe(rrule);
  } finally {
    await cleanUp(page, summary);
  }
});

test('duplicates a series only after confirmation and a single occurrence without its rule', async ({ page }) => {
  const summary = unique('Original');
  const copy = `${summary} copy`;
  try {
    await create(page, { summary, rrule: 'FREQ=DAILY;COUNT=3', start: '2027-03-09T12:00:00Z', end: '2027-03-09T13:00:00Z',
      location: 'Room 2', description: 'Agenda', reminderMinutes: [15] });
    let modal = await open(page, summary);
    await modal.getByRole('button', { name: 'Entire series', exact: true }).click();
    await modal.getByRole('button', { name: 'Duplicate series' }).click();
    modal = page.getByRole('dialog', { name: 'Create event' });
    await expect(modal.getByPlaceholder('Add title')).toHaveValue(summary);
    await expect(modal.locator('input[type=datetime-local]').first()).toHaveValue('2027-03-09T13:00');
    await expect(modal.getByLabel('Number of events')).toHaveValue('3');
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal).toBeHidden();
    expect(await find(page, summary)).toHaveLength(3);

    modal = await open(page, summary);
    await modal.getByRole('button', { name: 'Duplicate occurrence' }).click();
    modal = page.getByRole('dialog', { name: 'Create event' });
    await expect(modal.getByRole('combobox', { name: 'Recurrence' })).toHaveValue('none');
    await modal.getByPlaceholder('Add title').fill(copy);
    await sent(page, 'POST', modal.getByRole('button', { name: 'Create Event' }));
    await expect(modal).toBeHidden();
    const created = await find(page, copy);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ location: 'Room 2', description: 'Agenda', reminderMinutes: [15], rrule: null });
    expect(await find(page, summary)).toHaveLength(3);
  } finally {
    await cleanUp(page, summary, copy);
  }
});

test('moves a whole series to another calendar', async ({ page }) => {
  const source = await devCalendar(page);
  const added = await page.request.post('/api/calendars', { data: { displayName: unique('Move target') } });
  expect(added.status()).toBe(201);
  const target = (await added.json()).calendar as { id: string; href: string };
  const summary = unique('Moving');
  try {
    await create(page, { summary, rrule: 'FREQ=DAILY;COUNT=3' });
    const [, second] = await find(page, summary);
    expect((await page.request.patch(`/api/events/${second!.uid}`, { data: {
      calendarId: source, scope: 'this', recurrenceId: new Date(second!.startUtcMs).toISOString(), location: 'Elsewhere',
    } })).status()).toBe(200);

    const modal = await open(page, summary);
    await expect(modal.getByText('A series always moves as a whole, including changed occurrences.')).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
    await modal.getByLabel('Move to another calendar').selectOption(target.id);
    page.once('dialog', dialog => dialog.accept());
    await sent(page, 'POST', modal.getByRole('button', { name: 'Move', exact: true }));
    await expect(modal).toBeHidden();
    const moved = await find(page, summary);
    expect(moved.map(o => [o.calendarId, o.location])).toEqual([
      [target.id, null], [target.id, 'Elsewhere'], [target.id, null],
    ]);
  } finally {
    await cleanUp(page, summary);
    // The app cannot delete calendars, so remove this one from the server directly.
    const removed = await page.request.delete(`http://radicale:5232${target.href}`, {
      headers: { Authorization: `Basic ${btoa('testuser:testpass')}` },
    });
    expect(removed.ok()).toBe(true);
    await page.request.post('/api/sync', { data: {} });
  }
});

test('shows a failed move in the editor and keeps the event', async ({ page }) => {
  const source = await devCalendar(page);
  const summary = unique('Staying');
  try {
    await create(page, { summary });
    // A second calendar that exists only in this page; the move itself is answered by the test.
    await page.route('**/api/calendars', async route => {
      const response = await route.fetch();
      const body = await response.json();
      const dev = body.calendars.find((c: { id: string }) => c.id === source);
      await route.fulfill({ response, json: { calendars: [...body.calendars, { ...dev, id: 'other', displayName: 'Other QA' }] } });
    });
    await page.route('**/api/events/*/move', route => route.fulfill({ status: 502, json: {
      error: { code: 'MOVE_PARTIAL', message: 'x' },
    } }));
    const modal = await open(page, summary);
    await modal.getByLabel('Move to another calendar').selectOption('other');
    await modal.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(modal.getByRole('alert')).toHaveText(
      'The original could not be removed, so the event may now be in both calendars.');
    expect(await find(page, summary)).toHaveLength(1);
  } finally {
    await page.unrouteAll();
    await cleanUp(page, summary);
  }
});

test('fits a 360 px wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const summary = unique('Narrow');
  try {
    await create(page, { summary, rrule: 'FREQ=MONTHLY;BYDAY=2WE;UNTIL=20270630T215959Z' });
    const modal = await open(page, summary);
    await modal.getByRole('button', { name: 'Entire series', exact: true }).click();
    await expect(modal.getByLabel('Last date (included)')).toHaveValue('2027-06-30');
    const form = modal.locator('form');
    const overflow = () => form.evaluate(el => el.scrollWidth - el.clientWidth);
    expect(await overflow()).toBe(0);
    await modal.getByRole('combobox', { name: 'Recurrence' }).selectOption('WEEKLY');
    expect(await overflow()).toBe(0);
  } finally {
    await cleanUp(page, summary);
  }
});
