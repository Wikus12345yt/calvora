import crypto from 'node:crypto';
import { and, asc, eq, lte } from 'drizzle-orm';
import type {
  AccountDto,
  CalendarDto,
  ConnectRequest,
  SessionInfoDto,
  UpdatePreferencesRequest,
} from '@calvora/shared';
import type { Db } from '../db/client.js';
import {
  accounts,
  calendars,
  sessions,
  type AccountRow,
  type CalendarRow,
  type SessionRow,
} from '../db/schema.js';
import { encryptSecret } from '../crypto/credentials.js';
import { CaldavAuthError, CaldavError } from '../caldav/errors.js';
import {
  defaultCaldavClientFactory,
  syncAccount,
  type CaldavClientFactory,
} from './sync.service.js';
import { BadGatewayError, UnauthorizedError } from './errors.js';

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function toAccountSummaryDto(row: AccountRow): AccountDto {
  return {
    id: row.id,
    serverUrl: row.serverUrl,
    principalUrl: row.principalUrl,
    calendarHomeUrl: row.calendarHomeUrl,
    username: row.username,
    defaultTimezone: row.defaultTimezone,
    lastSyncAt: row.lastSyncAt,
    lastSyncStatus: row.lastSyncStatus as AccountDto['lastSyncStatus'],
    lastSyncError: row.lastSyncError,
  };
}

export function toSessionInfoDto(row: SessionRow): SessionInfoDto {
  return {
    id: row.id,
    accountId: row.accountId,
    userTimezone: row.userTimezone,
    defaultView: row.defaultView as SessionInfoDto['defaultView'],
    expiresAt: row.expiresAt,
  };
}

export function toCalendarDto(row: CalendarRow): CalendarDto {
  return {
    id: row.id,
    href: row.href,
    displayName: row.displayName,
    color: row.color,
    description: row.description,
    timezone: row.timezone,
    supportsVevent: row.supportsVevent,
    supportsVtodo: row.supportsVtodo,
    readOnly: row.readOnly,
    visible: row.visible,
    lastSyncedAt: row.lastSyncedAt,
  };
}

export interface ConnectAccountOptions {
  appSecret: string;
  sessionTtlDays: number;
  clientFactory?: CaldavClientFactory;
}

export interface ConnectAccountResult {
  rawToken: string;
  session: SessionInfoDto;
  account: AccountDto;
  calendars: CalendarDto[];
}

export async function connectAccount(
  db: Db,
  input: ConnectRequest,
  options: ConnectAccountOptions,
): Promise<ConnectAccountResult> {
  const clientFactory = options.clientFactory ?? defaultCaldavClientFactory;
  const client = clientFactory({
    serverUrl: input.serverUrl,
    username: input.username,
    password: input.password,
  });

  let discovery;
  try {
    discovery = await client.discover();
  } catch (err) {
    if (err instanceof CaldavAuthError) {
      throw new UnauthorizedError('Invalid CalDAV username or password');
    }
    if (err instanceof CaldavError) {
      throw new BadGatewayError(err.message);
    }
    throw new BadGatewayError(
      err instanceof Error
        ? `Cannot reach CalDAV server: ${err.message}`
        : 'Cannot reach CalDAV server',
    );
  }

  const encrypted = encryptSecret(input.password, options.appSecret);
  const now = Date.now();
  const normalizedUrl = input.serverUrl.trim().replace(/\/+$/, '');

  const existingAccount = db
    .select()
    .from(accounts)
    .where(and(eq(accounts.serverUrl, normalizedUrl), eq(accounts.username, input.username)))
    .get();

  const accountId = existingAccount?.id ?? crypto.randomUUID();

  if (existingAccount) {
    db.update(accounts)
      .set({
        principalUrl: discovery.principalUrl,
        calendarHomeUrl: discovery.calendarHomeUrl,
        encryptedPassword: encrypted.ciphertext,
        passwordIv: encrypted.iv,
        passwordTag: encrypted.tag,
        updatedAt: now,
      })
      .where(eq(accounts.id, accountId))
      .run();
  } else {
    db.insert(accounts)
      .values({
        id: accountId,
        serverUrl: normalizedUrl,
        principalUrl: discovery.principalUrl,
        calendarHomeUrl: discovery.calendarHomeUrl,
        username: input.username,
        encryptedPassword: encrypted.ciphertext,
        passwordIv: encrypted.iv,
        passwordTag: encrypted.tag,
        lastSyncAt: null,
        lastSyncStatus: 'idle',
        lastSyncError: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  await syncAccount(db, accountId, {
    appSecret: options.appSecret,
    client,
    forceFull: !existingAccount,
  });

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = now + options.sessionTtlDays * 86_400_000;
  const sessionId = crypto.randomUUID();

  purgeExpiredSessions(db);
  db.insert(sessions)
    .values({
      id: sessionId,
      accountId,
      tokenHash,
      userTimezone: input.timezone,
      defaultView: 'week',
      expiresAt,
      createdAt: now,
      lastSeenAt: now,
    })
    .run();

  const accountRow = db.select().from(accounts).where(eq(accounts.id, accountId)).get()!;
  const sessionRow = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;
  const calendarRows = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    // Match GET /api/calendars so the default calendar does not change after a reload.
    .orderBy(asc(calendars.displayName), asc(calendars.href))
    .all();

  return {
    rawToken,
    session: toSessionInfoDto(sessionRow),
    account: toAccountSummaryDto(accountRow),
    calendars: calendarRows.map(toCalendarDto),
  };
}

export interface AuthenticatedContext {
  session: SessionRow;
  account: AccountRow;
}

export function purgeExpiredSessions(db: Db, now = Date.now()): number {
  return db.delete(sessions).where(lte(sessions.expiresAt, now)).run().changes;
}

export function authenticateSession(db: Db, rawToken: string): AuthenticatedContext | null {
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();

  const sessionRow = db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .get();

  if (!sessionRow) return null;
  if (sessionRow.expiresAt <= now) {
    db.delete(sessions).where(eq(sessions.id, sessionRow.id)).run();
    return null;
  }

  const accountRow = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, sessionRow.accountId))
    .get();

  if (!accountRow) return null;

  db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, sessionRow.id)).run();

  return {
    session: { ...sessionRow, lastSeenAt: now },
    account: accountRow,
  };
}

export function deleteSessionByToken(db: Db, rawToken: string): void {
  const tokenHash = hashSessionToken(rawToken);
  db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
}

export function updateSessionPreferences(
  db: Db,
  sessionId: string,
  patch: UpdatePreferencesRequest,
): SessionInfoDto {
  const updates: Partial<typeof sessions.$inferInsert> = {};
  if (patch.userTimezone !== undefined) updates.userTimezone = patch.userTimezone;
  if (patch.defaultView !== undefined) updates.defaultView = patch.defaultView;

  if (Object.keys(updates).length > 0) {
    db.update(sessions).set(updates).where(eq(sessions.id, sessionId)).run();
  }

  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;
  return toSessionInfoDto(row);
}
