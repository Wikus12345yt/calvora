import { z } from 'zod';
import { AccountSyncStatusSchema, CalendarViewSchema, TimezoneSchema } from './common.js';

export const ConnectRequestSchema = z.object({
  serverUrl: z
    .string()
    .url('Please enter a valid http:// or https:// CalDAV server URL')
    .refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
      message: 'Server URL must use http:// or https://',
    }),
  username: z.string().min(1, 'Username is required').max(255),
  password: z.string().min(1, 'Password is required').max(1024),
  timezone: TimezoneSchema.optional().default('UTC'),
});
export type ConnectRequest = z.infer<typeof ConnectRequestSchema>;

export const AccountDtoSchema = z.object({
  id: z.string(),
  serverUrl: z.string(),
  principalUrl: z.string(),
  calendarHomeUrl: z.string(),
  username: z.string(),
  defaultTimezone: z.string(),
  lastSyncAt: z.number().nullable(),
  lastSyncStatus: AccountSyncStatusSchema,
  lastSyncError: z.string().nullable(),
});
export type AccountDto = z.infer<typeof AccountDtoSchema>;

export const SessionInfoDtoSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  userTimezone: z.string(),
  defaultView: CalendarViewSchema,
  expiresAt: z.number(),
});
export type SessionInfoDto = z.infer<typeof SessionInfoDtoSchema>;

export const SessionResponseSchema = z.object({
  authenticated: z.literal(true),
  userTimezone: z.string(),
  defaultView: CalendarViewSchema,
  account: AccountDtoSchema,
});
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

export const UpdatePreferencesRequestSchema = z
  .object({
    userTimezone: TimezoneSchema.optional(),
    defaultView: CalendarViewSchema.optional(),
  })
  .refine((v) => v.userTimezone !== undefined || v.defaultView !== undefined, {
    message: 'At least one preference must be provided',
  });
export type UpdatePreferencesRequest = z.infer<typeof UpdatePreferencesRequestSchema>;
