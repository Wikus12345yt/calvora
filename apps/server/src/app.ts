import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { parseDavUrl } from './caldav/url.js';
import { defaultCaldavClientFactory } from './services/sync.service.js';
import { ZodError } from 'zod';
import type { AppBindings, AppDeps } from './middleware/session.js';
import { createHealthRoutes } from './routes/health.js';
import { createAuthRoutes } from './routes/auth.js';
import { createCalendarRoutes } from './routes/calendars.js';
import { createSyncRoutes } from './routes/sync.js';
import { createSearchRoutes } from './routes/search.js';
import { createEventRoutes } from './routes/events.js';
import { createTodoRoutes } from './routes/todos.js';
import { createConflictRoutes } from './routes/conflicts.js';
import { createUndoRoutes } from './routes/undo.js';
import { AppError, ValidationError } from './services/errors.js';
import { CaldavAuthError, CaldavError, CaldavPreconditionError } from './caldav/errors.js';

export function createApp(options: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  const factory = options.clientFactory ?? defaultCaldavClientFactory;
  // Enforce the policy for both new connections and previously saved accounts.
  const deps: AppDeps = {
    ...options,
    clientFactory(credentials) {
      const url = parseDavUrl(credentials.serverUrl);
      if (!url) throw new ValidationError('Use an HTTP(S) CalDAV URL without embedded credentials.');
      const allowed = options.env.CALDAV_ALLOWED_ORIGINS;
      if (allowed?.length && !allowed.includes(url.origin)) {
        throw new AppError(403, 'CALDAV_ORIGIN_DENIED', 'This CalDAV server is not allowed.');
      }
      return factory(credentials);
    },
  };

  app.use('*', secureHeaders({
    xFrameOptions: 'DENY',
    // HTTPS termination and HSTS are configured by the deployment's reverse proxy.
    strictTransportSecurity: false,
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"], // Calendar coordinates and user colors.
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
    },
  }));

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  app.use(
    '/api/*',
    cors({
      origin: deps.env.CORS_ORIGIN,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
    }),
  );

  app.use('/api/*', async (c, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
    const site = c.req.header('Sec-Fetch-Site');
    const origin = c.req.header('Origin');
    if (site === 'same-origin' || (origin && origin === deps.env.CORS_ORIGIN)) return next();

    // Older browsers may send only Origin. HTTPS proxies should preserve Host.
    const target = new URL(c.req.url);
    if (deps.env.COOKIE_SECURE) target.protocol = 'https:';
    if (site === 'cross-site' || site === 'same-site' ||
        (origin !== undefined && origin !== target.origin)) {
      return c.json({ error: { code: 'ORIGIN_DENIED', message: 'Cross-origin write denied.' } }, 403);
    }
    await next();
  });

  app.use('/api/*', bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 1 MiB.' },
    }, 413),
  }));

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
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 410 | 500 | 502,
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
  app.route('/api/search', createSearchRoutes(deps));
  app.route('/api/events', createEventRoutes(deps));
  app.route('/api/todos', createTodoRoutes(deps));
  app.route('/api/conflicts', createConflictRoutes(deps));
  app.route('/api/undo', createUndoRoutes(deps));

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
