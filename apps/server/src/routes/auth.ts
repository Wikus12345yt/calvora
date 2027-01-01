import { Hono } from 'hono';
import { createConnectLimit } from '../middleware/connect-limit.js';
import { getCookie } from 'hono/cookie';
import { ConnectRequestSchema, UpdatePreferencesRequestSchema } from '@calvora/shared';
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  createSessionMiddleware,
  setSessionCookie,
  type AppBindings,
  type AppDeps,
} from '../middleware/session.js';
import {
  connectAccount,
  deleteSessionByToken,
  toAccountSummaryDto,
  toSessionInfoDto,
  updateSessionPreferences,
} from '../services/auth.service.js';

export function createAuthRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  const requireSession = createSessionMiddleware(deps.db);

  app.post('/connect', createConnectLimit(), async (c) => {
    const body = await c.req.json();
    const input = ConnectRequestSchema.parse(body);

    const result = await connectAccount(deps.db, input, {
      appSecret: deps.env.APP_SECRET,
      sessionTtlDays: deps.env.SESSION_TTL_DAYS,
      clientFactory: deps.clientFactory,
    });

    setSessionCookie(c, result.rawToken, deps.env);

    return c.json({
      session: result.session,
      account: result.account,
      calendars: result.calendars,
    });
  });

  app.post('/logout', (c) => {
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    if (rawToken) {
      deleteSessionByToken(deps.db, rawToken);
    }
    clearSessionCookie(c, deps.env);
    return c.body(null, 204);
  });

  app.get('/session', requireSession, (c) => {
    const session = c.get('session');
    const account = c.get('account');
    return c.json({
      session: toSessionInfoDto(session),
      account: toAccountSummaryDto(account),
    });
  });

  app.patch('/preferences', requireSession, async (c) => {
    const session = c.get('session');
    const body = await c.req.json();
    const input = UpdatePreferencesRequestSchema.parse(body);
    const updated = updateSessionPreferences(deps.db, session.id, input);
    return c.json({ session: updated });
  });

  return app;
}
