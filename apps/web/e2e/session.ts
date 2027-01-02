import { test, expect, type Browser, type BrowserContext } from '@playwright/test';

export const browserOptions = { baseURL: 'http://127.0.0.1:5173', timezoneId: 'Europe/Warsaw' };

/** One login for a whole file. The suite can reach the server's login limit, so honor Retry-After. Call from beforeAll. */
export async function signIn(browser: Browser): Promise<BrowserContext> {
  test.setTimeout(120_000);
  const session = await browser.newContext({
    ...browserOptions, viewport: { width: 1360, height: 850 }, isMobile: false, hasTouch: false,
  });
  const connect = () => session.request.post('/api/auth/connect', { data: {
    serverUrl: 'http://radicale:5232/', username: 'testuser', password: 'testpass', timezone: 'Europe/Warsaw',
  } });
  let response = await connect();
  if (response.status() === 429) {
    await new Promise(resolve => setTimeout(resolve, (Number(response.headers()['retry-after']) + 1) * 1000));
    response = await connect();
  }
  expect(response.status()).toBe(200);
  return session;
}
