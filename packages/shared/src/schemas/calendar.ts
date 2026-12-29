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

export const UpdateCalendarRequestSchema = z
  .object({
    visible: z.boolean().optional(),
    color: HexColorSchema.optional(),
  })
  .refine((v) => v.visible !== undefined || v.color !== undefined, {
    message: 'At least one field (visible or color) must be provided',
  });
export type UpdateCalendarRequest = z.infer<typeof UpdateCalendarRequestSchema>;
