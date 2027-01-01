import { z } from 'zod';
import { HexColorSchema } from './common.js';

export const CalendarDtoSchema = z.object({
  id: z.string(),
  href: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  color: z.string(),
  timezone: z.string().nullable(),
  supportsVevent: z.boolean(),
  supportsVtodo: z.boolean(),
  readOnly: z.boolean(),
  visible: z.boolean(),
  lastSyncedAt: z.number().nullable(),
});
export type CalendarDto = z.infer<typeof CalendarDtoSchema>;

export const CALENDAR_NAME_MAX_LENGTH = 120;

// DAV display names are single-line XML text, never URL segments.
export const CalendarDisplayNameSchema = z.string()
  .regex(/^[^\p{Cc}\p{Cs}\uFFFE\uFFFF]*$/u, 'Use a single line without control characters')
  .trim()
  .min(1, 'Enter a calendar name')
  .max(CALENDAR_NAME_MAX_LENGTH);

export const CreateCalendarRequestSchema = z.strictObject({
  displayName: CalendarDisplayNameSchema,
});
export type CreateCalendarRequest = z.infer<typeof CreateCalendarRequestSchema>;

export const UpdateCalendarRequestSchema = z
  .strictObject({
    displayName: CalendarDisplayNameSchema.optional(),
    visible: z.boolean().optional(),
    color: HexColorSchema.optional(),
  })
  .refine((v) => v.displayName !== undefined || v.visible !== undefined || v.color !== undefined, {
    message: 'At least one field (displayName, visible or color) must be provided',
  });
export type UpdateCalendarRequest = z.infer<typeof UpdateCalendarRequestSchema>;

// Keep the JSON upload comfortably below the API's 1 MiB request limit.
// The server additionally checks the UTF-8 byte length before parsing.
export const ICS_IMPORT_MAX_BYTES = 256 * 1024;
export const ICS_IMPORT_MAX_RESOURCES = 100;

export const IcsImportPreviewRequestSchema = z.strictObject({
  ics: z.string().min(1).max(ICS_IMPORT_MAX_BYTES),
});
export type IcsImportPreviewRequest = z.infer<typeof IcsImportPreviewRequestSchema>;

export const IcsImportConfirmRequestSchema = IcsImportPreviewRequestSchema.extend({
  previewToken: z.string().min(1).max(4096),
});
export type IcsImportConfirmRequest = z.infer<typeof IcsImportConfirmRequestSchema>;

export interface IcsImportItem {
  uid: string;
  componentType: 'VEVENT' | 'VTODO';
  summary: string;
  overrides: number;
}

export interface IcsImportPreview {
  previewToken: string;
  items: Array<IcsImportItem & { status: 'ready' | 'duplicate' }>;
}

export interface IcsImportResult {
  items: Array<IcsImportItem & {
    status: 'imported' | 'duplicate' | 'failed' | 'unconfirmed' | 'skipped';
    message?: string;
  }>;
}
