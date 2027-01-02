import { sql, type SQL } from 'drizzle-orm';
import type { SearchQuery, SearchResponse, SearchResult } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { getWallClockInTimezone, zonedWallClockToUtcMs } from '../ics/timezones.js';

const MAX_RESULTS = 30;
const DAY_MS = 86_400_000;

/** Midnight that starts a date (given as UTC midnight), for timed and for all-day items. */
function dayStart(dateUtcMs: number, timezone: string): { timed: number; allDay: number } {
  const d = new Date(dateUtcMs);
  return {
    allDay: dateUtcMs,
    timed: zonedWallClockToUtcMs({
      year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: 0, minute: 0, second: 0,
    }, timezone),
  };
}

// Search the projections, not raw ICS: recurring events have one master plus overrides.
// instr() treats '%' and '_' as ordinary characters. Both branches enforce ownership.
export function searchCalendar(
  db: Db, accountId: string, query: SearchQuery, timezone: string, nowMs = Date.now(),
): SearchResponse {
  const term = query.q.normalize('NFC').toLowerCase();
  const bound = ({ timed, allDay }: { timed: number; allDay: number }) =>
    sql`CASE WHEN dateOnly THEN ${allDay} ELSE ${timed} END`;

  const where: SQL[] = [sql`(instr(calvora_fold(summary), ${term}) > 0
       OR instr(calvora_fold(description), ${term}) > 0
       OR instr(calvora_fold(location), ${term}) > 0)`];
  if (query.calendarIds) {
    where.push(sql`calendarId IN (${sql.join(query.calendarIds.map((id) => sql`${id}`), sql`, `)})`);
  }
  if (query.type) where.push(sql`componentType = ${query.type === 'event' ? 'VEVENT' : 'VTODO'}`);
  if (query.status === 'completed') where.push(sql`taskStatus = 'COMPLETED'`);
  else if (query.status) where.push(sql`taskStatus NOT IN ('COMPLETED', 'CANCELLED')`);
  if (query.status === 'overdue') {
    const now = getWallClockInTimezone(nowMs, timezone);
    where.push(sql`dueAtUtc < ${bound({ timed: nowMs, allDay: Date.UTC(now.year, now.month - 1, now.day) })}`);
  }
  // A series matches from its first start until UNTIL; individual occurrences are not expanded.
  if (query.from) {
    const from = bound(dayStart(Date.parse(query.from), timezone));
    where.push(sql`(atUtcMs >= ${from} OR endAtUtc > ${from})`);
  }
  if (query.to) where.push(sql`atUtcMs < ${bound(dayStart(Date.parse(query.to) + DAY_MS, timezone))}`);

  const order = query.sort === 'date'
    ? sql`atUtcMs IS NULL, atUtcMs, componentType, id`
    : sql`CASE WHEN ${term} = '' THEN 0
               WHEN calvora_fold(summary) = ${term} THEN 0
               WHEN instr(calvora_fold(summary), ${term}) > 0 THEN 1 ELSE 2 END,
          updatedAt DESC, componentType, id`;

  const rows = db.all<Omit<SearchResult, 'isAllDay' | 'dueIsAllDay'> & { isAllDay: number; dateOnly: number }>(sql`
    WITH candidates AS (
      SELECT e.id, e.object_id AS objectId, c.id AS calendarId, c.display_name AS calendarName,
             'VEVENT' AS componentType, e.summary, e.description, e.location,
             e.start_at_utc AS atUtcMs, e.is_all_day AS isAllDay, e.updated_at AS updatedAt,
             CASE WHEN e.has_recurrence THEN coalesce(e.recurrence_until_utc + e.end_at_utc - e.start_at_utc + 1,
               ${Number.MAX_SAFE_INTEGER}) ELSE e.end_at_utc END AS endAtUtc,
             NULL AS taskStatus, NULL AS dueAtUtc, e.is_all_day AS dateOnly
      FROM calendars c
      JOIN events e ON e.calendar_id = c.id
      JOIN calendar_objects o ON o.id = e.object_id AND o.calendar_id = c.id
      WHERE c.account_id = ${accountId} AND c.visible = 1 AND o.sync_status <> 'pending_delete'
      UNION ALL
      SELECT t.id, t.object_id, c.id, c.display_name, 'VTODO', t.summary, t.description, NULL,
             coalesce(t.due_at_utc, t.dtstart_utc), 0, t.updated_at, NULL, t.status, t.due_at_utc,
             t.due_at_utc IS NOT NULL AND calvora_due_is_date(o.raw_ics)
      FROM calendars c
      JOIN todos t ON t.calendar_id = c.id
      JOIN calendar_objects o ON o.id = t.object_id AND o.calendar_id = c.id
      WHERE c.account_id = ${accountId} AND o.sync_status <> 'pending_delete'
    )
    SELECT id, objectId, calendarId, calendarName, componentType, summary, atUtcMs, isAllDay, dateOnly
    FROM candidates
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY ${order}
    LIMIT ${MAX_RESULTS + 1} OFFSET ${query.offset}
  `);
  return {
    results: rows.slice(0, MAX_RESULTS).map(({ dateOnly, ...row }) => ({
      ...row,
      isAllDay: Boolean(row.isAllDay),
      ...(row.componentType === 'VTODO' && dateOnly ? { dueIsAllDay: true } : {}),
    })),
    hasMore: rows.length > MAX_RESULTS,
  };
}
