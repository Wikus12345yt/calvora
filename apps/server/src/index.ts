import { serve } from '@hono/node-server';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { createApp } from './app.js';

function main(): void {
  const env = loadEnv();
  const { db, sqlite } = createDatabase(env.DB_PATH);
  const app = createApp({ db, env });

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
    server.close(() => {
      sqlite.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
