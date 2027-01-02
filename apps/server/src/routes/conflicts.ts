import { Hono } from 'hono';
import { ResolveConflictRequestSchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { listConflicts, resolveConflict } from '../services/conflict.service.js';

export function createConflictRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));

  app.get('/', async (c) => {
    const account = c.get('account');
    const conflicts = await listConflicts(deps.db, account, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });
    return c.json({ conflicts });
  });

  app.post('/:objectId/resolve', async (c) => {
    const account = c.get('account');
    const objectId = c.req.param('objectId');
    const body = await c.req.json();
    const input = ResolveConflictRequestSchema.parse(body);

    const result = await resolveConflict(deps.db, account, objectId, input, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json(result);
  });

  return app;
}
