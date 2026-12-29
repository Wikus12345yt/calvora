import { z } from 'zod';

export const CalendarViewSchema = z.enum(['day', 'week', 'month']);
export type CalendarView = z.infer<typeof CalendarViewSchema>;

export const SyncStatusSchema = z.enum([
  'synced',
  'pending_create',
  'pending_update',
  'pending_delete',
  'conflict',
]);
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

export const AccountSyncStatusSchema = z.enum(['idle', 'syncing', 'ok', 'error']);
export type AccountSyncStatus = z.infer<typeof AccountSyncStatusSchema>;

export const ComponentTypeSchema = z.enum(['VEVENT', 'VTODO']);
export type ComponentType = z.infer<typeof ComponentTypeSchema>;

export const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code like #3b82f6');

export const IsoDateTimeSchema = z
  .string()
  .min(10)
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Invalid ISO date/datetime string');

export const TimezoneSchema = z.string().min(1).max(100);

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
