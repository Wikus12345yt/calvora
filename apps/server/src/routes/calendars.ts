import { Hono } from 'hono';
import { CreateCalendarRequestSchema, IcsImportConfirmRequestSchema,
  IcsImportPreviewRequestSchema, UpdateCalendarRequestSchema } from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import { createCalendar, listAccountCalendars, updateCalendarSettings } from '../services/calendar.service.js';
import { exportCalendarIcs } from '../services/ics-export.service.js';
import { confirmIcsImport, previewIcsImport } from '../services/ics-import.service.js';

function attachmentHeaders(type: 'calendar' | 'event') {
  return {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': `attachment; filename="calvora-${type}.ics"`,
  };
}

export function createCalendarRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  const options = { appSecret: deps.env.APP_SECRET, clientFactory: deps.clientFactory };
  app.use('*', createSessionMiddleware(deps.db));

  app.get('/', (c) => {
    const account = c.get('account');
    const calendars = listAccountCalendars(deps.db, account.id);
    return c.json({ calendars });
  });

  app.get('/:id/export.ics', (c) => {
    const data = exportCalendarIcs(deps.db, c.get('account'), c.req.param('id'));
    return c.body(data, 200, attachmentHeaders('calendar'));
  });

  app.get('/:id/events/:objectId/export.ics', (c) => {
    const data = exportCalendarIcs(deps.db, c.get('account'), c.req.param('id'), c.req.param('objectId'));
    return c.body(data, 200, attachmentHeaders('event'));
  });

  app.post('/:id/import/preview', async (c) => {
    const input = IcsImportPreviewRequestSchema.parse(await c.req.json());
    const result = previewIcsImport(deps.db, c.get('session'), c.req.param('id'),
      input.ics, options.appSecret);
    return c.json(result);
  });

  app.post('/:id/import', async (c) => {
    const input = IcsImportConfirmRequestSchema.parse(await c.req.json());
    const result = await confirmIcsImport(deps.db, c.get('account'), c.get('session'),
      c.req.param('id'), input, options);
    return c.json(result);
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
