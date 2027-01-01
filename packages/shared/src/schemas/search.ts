import { z } from 'zod';
import { ComponentTypeSchema } from './common.js';

export const SearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(120),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const SearchResultSchema = z.object({
  id: z.string(),
  objectId: z.string(),
  calendarId: z.string(),
  calendarName: z.string(),
  componentType: ComponentTypeSchema,
  summary: z.string(),
  atUtcMs: z.number().int().nullable(),
  isAllDay: z.boolean(),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export const SearchResponseSchema = z.object({
  results: z.array(SearchResultSchema).max(30),
  hasMore: z.boolean(),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;
