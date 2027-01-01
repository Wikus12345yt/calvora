import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { createDatabase, type DatabaseHandle } from '../db/client.js';
import { accounts, sessions } from '../db/schema.js';
import { authenticateSession, hashSessionToken, purgeExpiredSessions } from '../services/auth.service.js';

let handle: DatabaseHandle;
const now = Date.UTC(2026, 0, 1);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  handle = createDatabase(':memory:');
});
afterEach(() => {
  vi.useRealTimers();
  handle.close();
});

describe('connect rate limit', () => {
  it('limits each direct peer, ignores forwarded headers, and releases slots at the exact boundary', async () => {
    const env = loadEnv({ NODE_ENV: 'test', APP_SECRET: crypto.randomUUID() });
    const app = createApp({ db: handle.db, env });
    // Invalid local input exercises admission control without contacting any server.
    const connect = (peer: string, forwarded = '192.0.2.1') => app.request('/api/auth/connect', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwarded }, body: '{}',
    }, { incoming: { socket: { remoteAddress: peer } } });
    for (let i = 0; i < 10; i++) expect((await connect('192.0.2.2')).status).toBe(400);
    const blocked = await connect('192.0.2.2', '192.0.2.3');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('60');
    expect(await blocked.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect((await connect('192.0.2.4')).status).toBe(400);
    expect((await app.request('/api/auth/session')).status).toBe(401);
    vi.setSystemTime(now + 59_999);
    expect((await connect('192.0.2.2')).headers.get('Retry-After')).toBe('1');
    vi.setSystemTime(now + 60_000);
    expect((await connect('192.0.2.2')).status).toBe(400);
  });
});

describe('session expiry', () => {
  it('deletes an expired token at lookup and retains the active session', () => {
    const { db } = handle;
    db.insert(accounts).values({ id: 'test', username: 'user', serverUrl: 'https://dav.example.org/',
      calendarHomeUrl: '/', principalUrl: '/', encryptedPassword: '', passwordTag: '', passwordIv: '',
      createdAt: now, updatedAt: now }).run();
    for (const [id, expiresAt] of [['expired', now], ['inactive', now - 1], ['active', now + 1]] as const) {
      db.insert(sessions).values({ id, tokenHash: hashSessionToken(id), accountId: 'test', expiresAt,
        createdAt: now - 100, lastSeenAt: now - 100 }).run();
    }
    expect(authenticateSession(db, 'expired')).toBeNull();
    expect(purgeExpiredSessions(db, now)).toBe(1);
    expect(purgeExpiredSessions(db, now)).toBe(0);
    expect(authenticateSession(db, 'active')?.session.id).toBe('active');
    expect(db.select({ id: sessions.id }).from(sessions).all()).toEqual([{ id: 'active' }]);
  });
});
