import { z } from 'zod';
import { IsoDateTimeSchema, SyncStatusSchema, TimezoneSchema } from './common.js';

export const EventStatusSchema = z.enum(['CONFIRMED', 'TENTATIVE', 'CANCELLED']);
export type EventStatus = z.infer<typeof EventStatusSchema>;

export const RecurrenceEditScopeSchema = z.enum(['all', 'this', 'following']);
export type RecurrenceEditScope = z.infer<typeof RecurrenceEditScopeSchema>;

// Four weeks, the longest lead time offered by the editor.
export const MAX_REMINDER_MINUTES = 40_320;
export const MAX_REMINDERS = 10;
export const ReminderMinutesSchema = z
  .array(z.number().int().min(0).max(MAX_REMINDER_MINUTES))
  .max(MAX_REMINDERS);

const EventOccurrenceFieldsSchema = z.object({
  id: z.string(),
  objectId: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  etag: z.string().nullable(),
  syncStatus: SyncStatusSchema,
  summary: z.string(),
  description: z.string().nullable(),
  location: z.string().nullable(),
  status: z.string().nullable(),
  isAllDay: z.boolean(),
  timezone: z.string().nullable(),
  start: z.string(),
  end: z.string(),
  startUtcMs: z.number(),
  endUtcMs: z.number(),
  isRecurring: z.boolean(),
  recurrenceId: z.string().nullable(),
  rrule: z.string().nullable(),
  linkedTodoUid: z.string().nullable(),
  reminderMinutes: z.array(z.number()),
  otherAlarms: z.number(),
});
export const EventOccurrenceDtoSchema = EventOccurrenceFieldsSchema.extend({
  // First event of a recurring series. Text fields are present only when this occurrence overrides them.
  series: EventOccurrenceFieldsSchema.pick({
    startUtcMs: true, endUtcMs: true, isAllDay: true, timezone: true,
  }).extend(EventOccurrenceFieldsSchema.pick({
    summary: true, description: true, location: true, reminderMinutes: true,
  }).partial().shape).extend({
    /** Dates of a rule with COUNT from this occurrence to the end, including both. */
    remainingCount: z.number().optional(),
  }).optional(),
});
export type EventOccurrenceDto = z.infer<typeof EventOccurrenceDtoSchema>;

export const ListEventsQuerySchema = z.object({
  start: IsoDateTimeSchema,
  end: IsoDateTimeSchema,
  tz: TimezoneSchema.optional().default('UTC'),
  calendarIds: z.string().optional(),
});
export type ListEventsQuery = z.infer<typeof ListEventsQuerySchema>;

export const CreateEventRequestSchema = z.object({
  calendarId: z.string().min(1),
  summary: z.string().min(1, 'Summary is required').max(500),
  start: IsoDateTimeSchema,
  end: IsoDateTimeSchema,
  isAllDay: z.boolean().optional().default(false),
  timezone: TimezoneSchema.optional().default('UTC'),
  description: z.string().max(20000).nullable().optional(),
  location: z.string().max(1000).nullable().optional(),
  status: EventStatusSchema.optional(),
  rrule: z.string().max(1000).nullable().optional(),
  linkedTodoUid: z.string().max(500).nullable().optional(),
  reminderMinutes: ReminderMinutesSchema.optional(),
});
export type CreateEventRequest = z.infer<typeof CreateEventRequestSchema>;

export const UpdateEventRequestSchema = z.object({
  calendarId: z.string().min(1),
  etag: z.string().nullable().optional(),
  scope: RecurrenceEditScopeSchema.optional().default('all'),
  recurrenceId: z.string().nullable().optional(),
  summary: z.string().min(1).max(500).optional(),
  start: IsoDateTimeSchema.optional(),
  end: IsoDateTimeSchema.optional(),
  isAllDay: z.boolean().optional(),
  timezone: TimezoneSchema.optional(),
  description: z.string().max(20000).nullable().optional(),
  location: z.string().max(1000).nullable().optional(),
  status: EventStatusSchema.nullable().optional(),
  reminderMinutes: ReminderMinutesSchema.optional(),
  rrule: z.string().max(1000).nullable().optional(),
});
export type UpdateEventRequest = z.infer<typeof UpdateEventRequestSchema>;

export const DeleteEventRequestSchema = z.object({
  calendarId: z.string().min(1),
  etag: z.string().nullable().optional(),
  scope: RecurrenceEditScopeSchema.optional().default('all'),
  recurrenceId: z.string().nullable().optional(),
});
export type DeleteEventRequest = z.infer<typeof DeleteEventRequestSchema>;

export const MoveEventRequestSchema = z.object({
  calendarId: z.string().min(1),
  targetCalendarId: z.string().min(1),
  etag: z.string().nullable().optional(),
});
export type MoveEventRequest = z.infer<typeof MoveEventRequestSchema>;

/** An existing event is named by calendarId and uid; its times are sent only when they change. */
export const RecurrencePreviewQuerySchema = z.object({
  rrule: z.string().min(1).max(1000),
  calendarId: z.string().min(1).optional(),
  uid: z.string().min(1).optional(),
  /** Preview the part of the series that starts with this occurrence. */
  recurrenceId: z.string().min(1).optional(),
  start: IsoDateTimeSchema.optional(),
  end: IsoDateTimeSchema.optional(),
  isAllDay: z.enum(['true', 'false']).optional(),
  timezone: TimezoneSchema.optional(),
}).refine(q => Boolean(q.calendarId) === Boolean(q.uid), 'calendarId and uid go together')
  .refine(q => Boolean(q.start) === Boolean(q.end), 'start and end go together')
  .refine(q => q.uid || q.start, 'start is required for a new event');
export type RecurrencePreviewQuery = z.infer<typeof RecurrencePreviewQuerySchema>;

export const RECURRENCE_PREVIEW_COUNT = 5;
export interface RecurrencePreview {
  isAllDay: boolean;
  /** Start times of the first occurrences; all-day dates are UTC midnights. */
  startsUtcMs: number[];
  hasMore: boolean;
}
