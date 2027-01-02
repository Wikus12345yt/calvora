import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { createDatabase, type DatabaseHandle } from '../db/client.js';
import { CaldavAuthError } from '../caldav/errors.js';

const handles: DatabaseHandle[] = [];
afterEach(() => {
  while (handles.length) handles.pop()?.close();
});

function setup(allowedOrigins?: string) {
  const handle = createDatabase(':memory:');
  handles.push(handle);
  const env = loadEnv({
    NODE_ENV: 'test', APP_SECRET: crypto.randomUUID(), CALDAV_ALLOWED_ORIGINS: allowedOrigins,
  });
  // Deliberately stop at the authentication boundary. No real network requests.
  const clientFactory = vi.fn(() => { throw new CaldavAuthError(); });
  const app = createApp({ db: handle.db, env, clientFactory });
  const connect = (serverUrl: string) => app.request('/api/auth/connect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverUrl, username: 'testuser', password: 'unit-test-only' }),
  });
  return { app, clientFactory, connect };
}

describe('HTTP API policy', () => {
  it('uses the package version for both healthy and unavailable database responses', async () => {
    const { app } = setup();
    const { default: manifest } = await import('../../package.json');
    const healthy = await app.request('/api/health');
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toStrictEqual({ ok: true, db: 'ok', version: manifest.version });
    handles.pop()!.close();
    const unavailable = await app.request('/api/health');
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toStrictEqual({ ok: false, db: 'error', version: manifest.version });
  });

  it.each(['cross-site', 'same-site'])('rejects untrusted %s browser writes', async (site) => {
    const { app } = setup();
    const response = await app.request('/api/auth/logout', {
      method: 'POST', headers: { Origin: 'https://other.example.org', 'Sec-Fetch-Site': site },
    });
    expect(response.status).toBe(403);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it.each([
    ['https://other.example.org', 403],
    ['null', 403],
    ['https://calendar.example.org', 204],
  ] as const)('checks Origin %s when Fetch Metadata is missing', async (origin, status) => {
    const { app } = setup();
    const response = await app.request('https://calendar.example.org/api/auth/logout', {
      method: 'POST', headers: { Origin: origin },
    });
    expect(response.status).toBe(status);
  });

  it('permits same-origin browser writes through a reverse proxy', async () => {
    const { app } = setup();
    const response = await app.request('/api/auth/logout', {
      method: 'POST', headers: { Origin: 'https://calendar.example.org', 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(response.status).toBe(204);
  });

  it('accepts an explicitly allowed origin with a CalDAV path', async () => {
    const { connect, clientFactory } = setup('https://dav.example.org, http://radicale:5232');
    expect((await connect('http://radicale:5232/calendars/')).status).toBe(401);
    expect(clientFactory).toHaveBeenCalledOnce();
  });

  it('rejects disallowed origins before sending the supplied credentials', async () => {
    const { connect, clientFactory } = setup('https://dav.example.org');
    for (const url of ['https://other.example.org/', 'http://dav.example.org/', 'https://dav.example.org:8443/']) {
      const response = await connect(url);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain('unit-test-only');
    }
    expect(clientFactory).not.toHaveBeenCalled();
  });

  it('rejects userinfo even if the optional allowlist is empty', async () => {
    const { connect, clientFactory } = setup('');
    expect((await connect('https://name:password@dav.example.org/')).status).toBe(400);
    expect(clientFactory).not.toHaveBeenCalled();
  });

  it('fails startup if the allowlist contains a non-origin value', () => {
    expect(() => loadEnv({ APP_SECRET: crypto.randomUUID(), CALDAV_ALLOWED_ORIGINS: 'https://dav.example.org/path/' })).toThrow(/CALDAV_ALLOWED_ORIGINS/);
  });

  it('does not cache API responses and sends browser security headers even on errors', async () => {
    const { app } = setup();
    const response = await app.request('/api/auth/session');
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
  });

  it('rejects oversized JSON before invoking the account service', async () => {
    const { app, clientFactory } = setup();
    const response = await app.request('/api/auth/connect', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'x'.repeat(1024 * 1024) }),
    });
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(clientFactory).not.toHaveBeenCalled();
  });
});
