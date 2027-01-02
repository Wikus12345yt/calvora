import { Hono } from 'hono';
import { SearchQuerySchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { searchCalendar } from '../services/search.service.js';

export function createSearchRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));
  app.get('/', (c) => {
    const query = SearchQuerySchema.parse(c.req.query());
    return c.json(searchCalendar(deps.db, c.get('account').id, query, c.get('session').userTimezone));
  });
  return app;
}
