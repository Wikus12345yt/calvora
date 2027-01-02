import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dueIsDate } from '../ics/parser.js';
import * as schema from './schema.js';

export type AppDatabase = BetterSQLite3Database<typeof schema>;
export type Db = AppDatabase;

export interface DatabaseHandle {
  db: AppDatabase;
  sqlite: Database.Database;
  close: () => void;
}

function resolveMigrationsFolder(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, 'migrations'),
    resolve(here, '../../src/db/migrations'),
  ];
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, 'meta/_journal.json'))) {
      return candidate;
    }
  }
  throw new Error(`Drizzle migrations folder not found. Checked: ${candidates.join(', ')}`);
}

export function createDatabase(dbPath: string): DatabaseHandle {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  if (dbPath !== ':memory:') {
    sqlite.pragma('journal_mode = WAL');
  }
  // SQLite's built-in lower() only handles ASCII. Keep literal searches Unicode-aware.
  sqlite.function('calvora_fold', { deterministic: true }, (value: string | null) =>
    value?.normalize('NFC').toLowerCase() ?? '',
  );
  sqlite.function('calvora_due_is_date', { deterministic: true }, (rawIcs: string) => Number(dueIsDate(rawIcs)));
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: resolveMigrationsFolder() });

  return {
    db,
    sqlite,
    close: () => sqlite.close(),
  };
}
