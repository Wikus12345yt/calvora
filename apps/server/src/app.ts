import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { cors } from 'hono/cors';
import { ZodError } from 'zod';
import type { AppBindings, AppDeps } from './middleware/session.js';
import { createHealthRoutes } from './routes/health.js';
import { createAuthRoutes } from './routes/auth.js';
import { createCalendarRoutes } from './routes/calendars.js';
import { createSyncRoutes } from './routes/sync.js';
import { createEventRoutes } from './routes/events.js';
import { createTodoRoutes } from './routes/todos.js';
import { createConflictRoutes } from './routes/conflicts.js';
import { AppError } from './services/errors.js';
import { CaldavAuthError, CaldavError, CaldavPreconditionError } from './caldav/errors.js';

export function createApp(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.use(
    '/api/*',
    cors({
      origin: deps.env.CORS_ORIGIN,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
    }),
  );

  app.onError((err, c) => {
    if (err instanceof ZodError) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request payload',
            details: err.flatten(),
          },
        },
        400,
      );
    }

    if (err instanceof AppError) {
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            details: err.details,
          },
        },
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 500 | 502,
      );
    }

    if (err instanceof CaldavAuthError) {
      return c.json(
        {
          error: {
            code: 'CALDAV_AUTH_FAILED',
            message: err.message,
          },
        },
        401,
      );
    }

    if (err instanceof CaldavPreconditionError) {
      return c.json(
        {
          error: {
            code: 'ETAG_CONFLICT',
            message: err.message,
          },
        },
        409,
      );
    }

    if (err instanceof CaldavError) {
      return c.json(
        {
          error: {
            code: 'CALDAV_UPSTREAM_ERROR',
            message: err.message,
            details: { upstreamStatus: err.statusCode },
          },
        },
        502,
      );
    }

    if (err instanceof SyntaxError) {
      return c.json(
        {
          error: {
            code: 'INVALID_JSON',
            message: 'Malformed JSON request body',
          },
        },
        400,
      );
    }

    console.error('[calvora] Unhandled error:', err);
    return c.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      },
      500,
    );
  });

  app.route('/api/health', createHealthRoutes(deps));
  app.route('/api/auth', createAuthRoutes(deps));
  app.route('/api/calendars', createCalendarRoutes(deps));
  app.route('/api/sync', createSyncRoutes(deps));
  app.route('/api/events', createEventRoutes(deps));
  app.route('/api/todos', createTodoRoutes(deps));
  app.route('/api/conflicts', createConflictRoutes(deps));

  if (deps.env.NODE_ENV === 'production') {
    app.get('/assets/*', serveStatic({ root: './public' }));
    const index = serveStatic<AppBindings>({ path: './public/index.html' });
    app.get('*', async (c, next) => {
      const path = c.req.path;
      // Unknown API routes and missing assets must never return HTML with status 200.
      if (path !== '/' && path !== '/index.html' && (
        /^\/(api|assets)(\/|$)/.test(path) || path.includes('.') ||
        !c.req.header('Accept')?.includes('text/html')
      )) return c.notFound();
      c.header('Cache-Control', 'no-cache');
      return index(c, next);
    });
  }

  return app;
}
