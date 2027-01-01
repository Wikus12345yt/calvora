import { Hono } from 'hono';
import { CreateCalendarRequestSchema, UpdateCalendarRequestSchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { createCalendar, listAccountCalendars, updateCalendarSettings } from '../services/calendar.service.js';

export function createCalendarRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  const options = { appSecret: deps.env.APP_SECRET, clientFactory: deps.clientFactory };
  app.use('*', createSessionMiddleware(deps.db));

  app.get('/', (c) => {
    const account = c.get('account');
    const calendars = listAccountCalendars(deps.db, account.id);
    return c.json({ calendars });
  });

  app.post('/', async (c) => {
    const input = CreateCalendarRequestSchema.parse(await c.req.json());
    const calendar = await createCalendar(deps.db, c.get('account'), input, options);
    return c.json({ calendar }, 201);
  });

  app.patch('/:id', async (c) => {
    const account = c.get('account');
    const id = c.req.param('id');
    const body = await c.req.json();
    const input = UpdateCalendarRequestSchema.parse(body);
    const calendar = await updateCalendarSettings(deps.db, account, id, input, options);
    return c.json({ calendar });
  });

  return app;
}
