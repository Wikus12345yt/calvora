import { z } from 'zod';
import { ComponentTypeSchema } from './common.js';

export const TriggerSyncRequestSchema = z.object({
  forceFull: z.boolean().optional().default(false),
  calendarId: z.string().min(1).optional(),
});
export type TriggerSyncRequest = z.infer<typeof TriggerSyncRequestSchema>;

export const SyncResultDtoSchema = z.object({
  syncedCalendars: z.number().int(),
  updatedObjects: z.number().int(),
  deletedObjects: z.number().int(),
  conflictsCount: z.number().int(),
  syncedAt: z.number(),
  durationMs: z.number().int().nonnegative(),
});
export type SyncResultDto = z.infer<typeof SyncResultDtoSchema>;

export const ConflictDtoSchema = z.object({
  objectId: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  href: z.string(),
  componentType: ComponentTypeSchema,
  localEtag: z.string().nullable(),
  remoteEtag: z.string().nullable(),
  localIcs: z.string(),
  remoteIcs: z.string().nullable(),
  localSummary: z.string().nullable(),
  remoteSummary: z.string().nullable(),
  detectedAt: z.number().nullable(),
});
export type ConflictDto = z.infer<typeof ConflictDtoSchema>;

export const ResolveConflictRequestSchema = z.object({
  resolution: z.enum(['keep_local', 'keep_remote']),
});
export type ResolveConflictRequest = z.infer<typeof ResolveConflictRequestSchema>;
