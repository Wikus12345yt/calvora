import { z } from 'zod';
import { ComponentTypeSchema } from './common.js';

/** The token comes from a delete response. The server keeps the deleted data itself and never accepts it from a client. */
export const UndoRequestSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
});
export type UndoRequest = z.infer<typeof UndoRequestSchema>;

export const UndoResultSchema = z.object({
  restored: z.literal(true),
  componentType: ComponentTypeSchema,
  objectId: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  etag: z.string().nullable(),
});
export type UndoResult = z.infer<typeof UndoResultSchema>;
