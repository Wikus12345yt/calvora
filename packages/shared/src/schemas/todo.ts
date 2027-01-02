import { z } from 'zod';
import { IsoDateTimeSchema, SyncStatusSchema, TimezoneSchema } from './common.js';
import { ReminderMinutesSchema } from './event.js';

export const TodoStatusSchema = z.enum([
  'NEEDS-ACTION',
  'IN-PROCESS',
  'COMPLETED',
  'CANCELLED',
]);
export type TodoStatus = z.infer<typeof TodoStatusSchema>;

export const TodoDtoSchema = z.object({
  id: z.string(),
  objectId: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  etag: z.string().nullable(),
  syncStatus: SyncStatusSchema,
  summary: z.string(),
  description: z.string().nullable(),
  status: TodoStatusSchema,
  priority: z.number().int().min(0).max(9),
  percentComplete: z.number().int().min(0).max(100),
  due: z.string().nullable(),
  dueAtUtc: z.number().nullable(),
  /** True for a DATE deadline, whose due value is UTC midnight of that date. */
  dueIsAllDay: z.boolean(),
  dtstartUtc: z.number().nullable(),
  completedAtUtc: z.number().nullable(),
  estimatedMinutes: z.number().int().min(5).max(1440),
  categories: z.array(z.string()),
  /** Minutes before the due time, or before local midnight of an all-day due date. */
  reminderMinutes: z.array(z.number()),
  otherAlarms: z.number(),
});
export type TodoDto = z.infer<typeof TodoDtoSchema>;

export const ListTodosQuerySchema = z.object({
  calendarId: z.string().optional(),
  calendarIds: z.string().optional(),
  status: z
    .enum(['all', 'open', 'completed', 'NEEDS-ACTION', 'IN-PROCESS', 'COMPLETED', 'CANCELLED'])
    .optional()
    .default('open'),
  includeCompleted: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type ListTodosQuery = z.infer<typeof ListTodosQuerySchema>;

export const CreateTodoRequestSchema = z.object({
  requestId: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  calendarId: z.string().min(1),
  summary: z.string().min(1, 'Summary is required').max(500),
  description: z.string().max(20000).nullable().optional(),
  status: TodoStatusSchema.optional().default('NEEDS-ACTION'),
  priority: z.number().int().min(0).max(9).optional().default(0),
  due: IsoDateTimeSchema.nullable().optional(),
  dueIsAllDay: z.boolean().optional(),
  estimatedMinutes: z.number().int().min(5).max(1440).optional().default(30),
  categories: z.array(z.string().max(64)).optional(),
  reminderMinutes: ReminderMinutesSchema.optional(),
});
export type CreateTodoRequest = z.infer<typeof CreateTodoRequestSchema>;

export const UpdateTodoRequestSchema = z.object({
  calendarId: z.string().min(1),
  etag: z.string().nullable().optional(),
  summary: z.string().min(1).max(500).optional(),
  description: z.string().max(20000).nullable().optional(),
  status: TodoStatusSchema.optional(),
  priority: z.number().int().min(0).max(9).optional(),
  percentComplete: z.number().int().min(0).max(100).optional(),
  due: IsoDateTimeSchema.nullable().optional(),
  dueIsAllDay: z.boolean().optional(),
  estimatedMinutes: z.number().int().min(5).max(1440).optional(),
  categories: z.array(z.string().max(64)).optional(),
  reminderMinutes: ReminderMinutesSchema.optional(),
});
export type UpdateTodoRequest = z.infer<typeof UpdateTodoRequestSchema>;

export const DeleteTodoQuerySchema = z.object({
  calendarId: z.string().min(1),
  etag: z.string().nullable().optional(),
});
export type DeleteTodoQuery = z.infer<typeof DeleteTodoQuerySchema>;

export const TimeBlockTodoRequestSchema = z.object({
  sourceCalendarId: z.string().min(1).optional(),
  targetCalendarId: z.string().min(1),
  start: IsoDateTimeSchema,
  end: IsoDateTimeSchema,
  timezone: TimezoneSchema.optional().default('UTC'),
});
export type TimeBlockTodoRequest = z.infer<typeof TimeBlockTodoRequestSchema>;
