import { z } from 'zod';
import { ComponentTypeSchema } from './common.js';
import { TodoStatusSchema } from './todo.js';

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

/** Readable fields of one side of a conflict. For a series they describe the whole series, not its exceptions. */
export const ConflictVersionSchema = z.object({
  summary: z.string(),
  startAtUtc: z.number().nullable(),
  endAtUtc: z.number().nullable(),
  isAllDay: z.boolean(),
  dueAtUtc: z.number().nullable(),
  dueIsAllDay: z.boolean(),
  status: TodoStatusSchema.nullable(),
  percentComplete: z.number().int().nullable(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  isSeries: z.boolean(),
  exceptionCount: z.number().int().nonnegative(),
});
export type ConflictVersion = z.infer<typeof ConflictVersionSchema>;

export const ConflictFieldSchema = z.enum(['summary', 'start', 'end', 'due', 'status', 'location', 'description', 'series']);
export type ConflictField = z.infer<typeof ConflictFieldSchema>;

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
  /** 'unknown' means the server could not be asked, so the item must not be presented as deleted. */
  remoteState: z.enum(['present', 'deleted', 'unknown']).optional(),
  /** Null when that version is missing or cannot be read. */
  local: ConflictVersionSchema.nullable().optional(),
  remote: ConflictVersionSchema.nullable().optional(),
  differences: z.array(ConflictFieldSchema).optional(),
  /** The versions also differ in something the fields above do not show. */
  hiddenDifferences: z.boolean().optional(),
});
export type ConflictDto = z.infer<typeof ConflictDtoSchema>;

export const ResolveConflictRequestSchema = z.object({
  resolution: z.enum(['keep_local', 'keep_remote', 'keep_both']),
});
export type ResolveConflictRequest = z.infer<typeof ResolveConflictRequestSchema>;
