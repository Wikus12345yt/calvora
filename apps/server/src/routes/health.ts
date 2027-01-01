import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { version } from '../version.js';
import type { AppBindings, AppDeps } from '../middleware/session.js';

export function createHealthRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.get('/', (c) => {
    try {
      deps.db.run(sql`SELECT 1`);
      return c.json({ ok: true, db: 'ok', version });
    } catch {
      return c.json({ ok: false, db: 'error', version }, 503);
    }
  });

  return app;
}
