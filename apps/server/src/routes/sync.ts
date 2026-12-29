import { Hono } from 'hono';
import { TriggerSyncRequestSchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { syncAccount } from '../services/sync.service.js';

export function createSyncRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));

  app.post('/', async (c) => {
    const account = c.get('account');
    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim().length > 0) {
        rawBody = JSON.parse(text);
      }
    } catch {
      rawBody = {};
    }
    const input = TriggerSyncRequestSchema.parse(rawBody);

    const result = await syncAccount(deps.db, account.id, {
      calendarId: input.calendarId,
      forceFull: input.forceFull,
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json(result);
  });

  return app;
}
