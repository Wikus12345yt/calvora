import { Hono } from 'hono';
import {
  CreateEventRequestSchema,
  DeleteEventRequestSchema,
  ListEventsQuerySchema,
  UpdateEventRequestSchema,
} from '@calvora/shared';
import { createSessionMiddleware, type AppBindings, type AppDeps } from '../middleware/session.js';
import {
  createEvent,
  deleteEvent,
  queryEventOccurrences,
  updateEvent,
} from '../services/event.service.js';

export function createEventRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use('*', createSessionMiddleware(deps.db));

  app.get('/', (c) => {
    const account = c.get('account');
    const session = c.get('session');
    const query = ListEventsQuerySchema.parse(c.req.query());
    const occurrences = queryEventOccurrences(deps.db, account.id, query, session.userTimezone);
    return c.json({
      occurrences,
      syncState: {
        lastSyncedAt: account.lastSyncAt,
        status: account.lastSyncStatus,
      },
    });
  });

  app.post('/', async (c) => {
    const account = c.get('account');
    const session = c.get('session');
    const body = await c.req.json();
    const input = CreateEventRequestSchema.parse(body);

    const created = await createEvent(deps.db, account, input, session.userTimezone, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json(
      {
        event: {
          objectId: created.objectId,
          uid: created.uid,
          etag: created.etag,
        },
        occurrences: created.occurrences,
      },
      201,
    );
  });

  app.patch('/:uid', async (c) => {
    const account = c.get('account');
    const session = c.get('session');
    const uid = decodeURIComponent(c.req.param('uid'));
    const body = await c.req.json();
    const input = UpdateEventRequestSchema.parse(body);

    const updated = await updateEvent(deps.db, account, uid, input, session.userTimezone, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json({
      event: {
        objectId: updated.objectId,
        uid: updated.uid,
        etag: updated.etag,
      },
      occurrences: updated.occurrences,
    });
  });

  app.delete('/:uid', async (c) => {
    const account = c.get('account');
    const uid = decodeURIComponent(c.req.param('uid'));
    const query = DeleteEventRequestSchema.parse(c.req.query());

    const result = await deleteEvent(deps.db, account, uid, query, {
      appSecret: deps.env.APP_SECRET,
      clientFactory: deps.clientFactory,
    });

    return c.json(result);
  });

  return app;
}
