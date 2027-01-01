import { serve } from '@hono/node-server';
import { purgeExpiredSessions } from './services/auth.service.js';
import { recoverInterruptedSyncs } from './services/sync.service.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { createApp } from './app.js';

function main(): void {
  const env = loadEnv();
  const { db, sqlite } = createDatabase(env.DB_PATH);
  recoverInterruptedSyncs(db);
  const app = createApp({ db, env });
  purgeExpiredSessions(db);
  const sweep = setInterval(() => {
    try {
      purgeExpiredSessions(db);
    } catch (error) {
      console.error('[calvora-server] Session cleanup failed', error);
    }
  }, 60 * 60 * 1000);
  sweep.unref();

  const server = serve(
    {
      fetch: app.fetch,
      port: env.PORT,
      hostname: env.HOST,
    },
    (info) => {
      console.log(`[calvora-server] listening on http://${info.address}:${info.port}`);
    },
  );

  const shutdown = (signal: string) => {
    console.log(`[calvora-server] received ${signal}, shutting down...`);
    clearInterval(sweep);
    server.close(() => {
      sqlite.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
