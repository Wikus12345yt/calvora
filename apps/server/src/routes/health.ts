import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import type { AppBindings, AppDeps } from '../middleware/session.js';

export function createHealthRoutes(deps: AppDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.get('/', (c) => {
    try {
      deps.db.run(sql`SELECT 1`);
      return c.json({ ok: true, db: 'ok', version: '0.1.0' });
    } catch {
      return c.json({ ok: false, db: 'error', version: '0.1.0' }, 503);
    }
  });

  return app;
}
