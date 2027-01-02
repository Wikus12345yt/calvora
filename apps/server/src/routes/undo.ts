import { Hono } from 'hono';
import { UndoRequestSchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { undoDelete } from '../services/undo.service.js';

export function createUndoRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));
  app.post('/', async (c) => {
    const { token } = UndoRequestSchema.parse(await c.req.json());
    return c.json(await undoDelete(deps.db, c.get('account'), token, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    }));
  });
  return app;
}
