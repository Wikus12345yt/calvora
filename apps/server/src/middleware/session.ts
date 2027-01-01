import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Db } from '../db/client.js';
import type { AccountRow, SessionRow } from '../db/schema.js';
import type { EnvConfig } from '../config/env.js';
import type { CaldavClientFactory } from '../services/sync.service.js';
import { authenticateSession } from '../services/auth.service.js';
import { UnauthorizedError } from '../services/errors.js';

export const SESSION_COOKIE_NAME = 'calvora_session';

export interface AppDeps {
  db: Db;
  env: EnvConfig;
  clientFactory?: CaldavClientFactory;
}

export interface AppVariables {
  session: SessionRow;
  account: AccountRow;
}

export interface AppBindings {
  Bindings: { incoming?: { socket: { remoteAddress?: string } } };
  Variables: AppVariables;
}

export function setSessionCookie(c: Context, rawToken: string, env: EnvConfig): void {
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.COOKIE_SECURE,
    path: '/',
    maxAge: env.SESSION_TTL_DAYS * 86_400,
  });
}

export function clearSessionCookie(c: Context, env: EnvConfig): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: '/',
    secure: env.COOKIE_SECURE,
    sameSite: 'Lax',
  });
}

export function createSessionMiddleware(db: Db): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    if (!rawToken) {
      throw new UnauthorizedError('Missing session cookie');
    }
    const auth = authenticateSession(db, rawToken);
    if (!auth) {
      throw new UnauthorizedError('Invalid or expired session');
    }
    c.set('session', auth.session);
    c.set('account', auth.account);
    await next();
  };
}
