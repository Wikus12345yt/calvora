import { test, expect, type Page } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:5173', timezoneId: 'Europe/Warsaw' });

async function login(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('CalDAV Server URL')).toHaveValue('http://radicale:5232/');
  await page.getByLabel('Username').fill('testuser');
  await page.getByLabel('Password').fill('testpass');
  await page.getByLabel('Display Timezone').selectOption('Europe/Warsaw');
  await page.getByRole('button', { name: 'Connect CalDAV Account' }).click();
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
  await login(page);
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
