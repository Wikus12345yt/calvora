import { sql } from 'drizzle-orm';
import type { SearchQuery, SearchResponse, SearchResult } from '@calvora/shared';
import type { Db } from '../db/client.js';

const MAX_RESULTS = 30;

// Search the projections, not raw ICS: recurring events have one master plus overrides.
// instr() treats '%' and '_' as ordinary characters. Both branches enforce ownership.
export function searchCalendar(db: Db, accountId: string, query: SearchQuery): SearchResponse {
  const term = query.q.normalize('NFC').toLowerCase();
  const rows = db.all<Omit<SearchResult, 'isAllDay'> & { isAllDay: number }>(sql`
    WITH candidates AS (
      SELECT e.id, e.object_id AS objectId, c.id AS calendarId, c.display_name AS calendarName,
             'VEVENT' AS componentType, e.summary, e.description, e.location,
             e.start_at_utc AS atUtcMs, e.is_all_day AS isAllDay, e.updated_at AS updatedAt
      FROM calendars c
      JOIN events e ON e.calendar_id = c.id
      JOIN calendar_objects o ON o.id = e.object_id AND o.calendar_id = c.id
      WHERE c.account_id = ${accountId} AND c.visible = 1 AND o.sync_status <> 'pending_delete'
      UNION ALL
      SELECT t.id, t.object_id, c.id, c.display_name, 'VTODO', t.summary, t.description, NULL,
             coalesce(t.due_at_utc, t.dtstart_utc), 0, t.updated_at
      FROM calendars c
      JOIN todos t ON t.calendar_id = c.id
      JOIN calendar_objects o ON o.id = t.object_id AND o.calendar_id = c.id
      WHERE c.account_id = ${accountId} AND o.sync_status <> 'pending_delete'
    )
    SELECT id, objectId, calendarId, calendarName, componentType, summary, atUtcMs, isAllDay
    FROM candidates
    WHERE instr(calvora_fold(summary), ${term}) > 0
       OR instr(calvora_fold(description), ${term}) > 0
       OR instr(calvora_fold(location), ${term}) > 0
    ORDER BY CASE WHEN calvora_fold(summary) = ${term} THEN 0
                  WHEN instr(calvora_fold(summary), ${term}) > 0 THEN 1 ELSE 2 END,
             updatedAt DESC, componentType, id
    LIMIT ${MAX_RESULTS + 1}
  `);
  return {
    results: rows.slice(0, MAX_RESULTS).map(row => ({ ...row, isAllDay: Boolean(row.isAllDay) })),
    hasMore: rows.length > MAX_RESULTS,
  };
}
