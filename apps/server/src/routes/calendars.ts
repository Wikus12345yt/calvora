import { Hono } from 'hono';
import { UpdateCalendarRequestSchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { listAccountCalendars, updateCalendarSettings } from '../services/calendar.service.js';

export function createCalendarRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));

  app.get('/', (c) => {
    const account = c.get('account');
    const calendars = listAccountCalendars(deps.db, account.id);
    return c.json({ calendars });
  });

  app.patch('/:id', async (c) => {
    const account = c.get('account');
    const id = c.req.param('id');
    const body = await c.req.json();
    const input = UpdateCalendarRequestSchema.parse(body);
    const calendar = updateCalendarSettings(deps.db, account.id, id, input);
    return c.json({ calendar });
  });

  return app;
}
