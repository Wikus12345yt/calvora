import { z } from 'zod';
import { ComponentTypeSchema } from './common.js';

export const SearchQuerySchema = z.object({
  q: z.string().trim().max(120).default(''),
  /** Comma-separated calendar IDs. */
  calendarIds: z.string().max(4000)
    .transform((value) => value.split(',').map((id) => id.trim()).filter(Boolean))
    .pipe(z.array(z.string()).min(1)).optional(),
  type: z.enum(['event', 'task']).optional(),
  /** Task status; events have none, so any value leaves them out. */
  status: z.enum(['open', 'completed', 'overdue']).optional(),
  /** Inclusive calendar dates in the session timezone. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  sort: z.enum(['relevance', 'date']).default('relevance'),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).refine(
  ({ q, calendarIds, type, status, from, to }) =>
    q.length >= 2 || (q === '' && Boolean(calendarIds || type || status || from || to)),
  { path: ['q'], message: 'Enter at least two characters or choose a filter' },
);
/** Search request as written in the URL. */
export type SearchParams = z.input<typeof SearchQuerySchema>;
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const SearchResultSchema = z.object({
  id: z.string(),
  objectId: z.string(),
  calendarId: z.string(),
  calendarName: z.string(),
  componentType: ComponentTypeSchema,
  summary: z.string(),
  /** For a recurring event this is one occurrence: the next one, or the last one when the series has ended. */
  atUtcMs: z.number().int().nullable(),
  isAllDay: z.boolean(),
  /** Present only for a task whose deadline is a date: atUtcMs is then UTC midnight. */
  dueIsAllDay: z.boolean().optional(),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export const SearchResponseSchema = z.object({
  results: z.array(SearchResultSchema).max(30),
  /** Further rows exist. They can turn out to be series without an occurrence in the range, so a page may be short or empty. */
  hasMore: z.boolean(),
  /** Offset of the next page. Counting results instead repeats rows, because skipped series also use an offset. */
  nextOffset: z.number().int().optional(),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;
