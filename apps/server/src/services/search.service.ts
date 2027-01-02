import { eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { SearchQuery, SearchResponse, SearchResult } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendarObjects, calendars } from '../db/schema.js';
import { expandCalendarObjectEvents } from '../ics/recurrence.js';
import { getWallClockInTimezone, zonedWallClockToUtcMs } from '../ics/timezones.js';

const MAX_RESULTS = 30;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** Long daily series take up to a quarter of a second each. Once a page has used this, the rest keep their first date. */
const EXPANSION_BUDGET_MS = 1000;

interface Bound { timed: number; allDay: number }
const reached = (item: { startUtcMs: number; isAllDay: boolean }, bound: Bound) =>
  item.startUtcMs >= (item.isAllDay ? bound.allDay : bound.timed);

/**
 * The occurrence that stands for a whole series: the first one starting at or after `next`, else one
 * already running when the range starts, else the last one when no range start is given.
 * Undefined when the range has none. Like the calendar, it sees only the first 5000 dates of a series.
 */
function pickOccurrence(
  series: { rawIcs: string; calendarTimezone: string; durationMs: number },
  next: Bound,
  range: { from?: Bound; to?: Bound },
) {
  const { rawIcs, calendarTimezone, durationMs } = series;
  const expand = (rangeStartUtcMs: number, rangeEndUtcMs: number, limit?: number) => expandCalendarObjectEvents({
    objectId: '', calendarId: '', etag: null, syncStatus: 'synced', targetTimezone: 'UTC',
    rawIcs, calendarTimezone, rangeStartUtcMs, rangeEndUtcMs, limit,
  }).filter((item) => !range.to || !reached(item, range.to));
  const end = range.to ? Math.max(range.to.timed, range.to.allDay) : Infinity;
  // Moved occurrences are found out of order, and running ones come first; neither may use up the limit.
  const limit = 2 + (rawIcs.match(/^RECURRENCE-ID/gim)?.length ?? 0) + Math.min(1000, Math.ceil(durationMs / HOUR_MS));
  const upcoming = expand(Math.min(next.timed, next.allDay), end, limit);
  const found = upcoming.find((item) => reached(item, next));
  if (found) return found;
  if (range.from) {
    return upcoming.find((item) => item.endUtcMs > (item.isAllDay ? range.from!.allDay : range.from!.timed));
  }
  return expand(-Infinity, end).at(-1);
}

/** Midnight that starts a date (given as UTC midnight), for timed and for all-day items. */
function dayStart(dateUtcMs: number, timezone: string): Bound {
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
  const wallClock = getWallClockInTimezone(nowMs, timezone);
  const now: Bound = { timed: nowMs, allDay: Date.UTC(wallClock.year, wallClock.month - 1, wallClock.day) };
  const from = query.from ? dayStart(Date.parse(query.from), timezone) : undefined;
  const to = query.to ? dayStart(Date.parse(query.to) + DAY_MS, timezone) : undefined;
  const bound = ({ timed, allDay }: Bound) =>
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
  if (query.status === 'overdue') where.push(sql`dueAtUtc < ${bound(now)}`);
  // SQL lets a series through from its first start until UNTIL. Its occurrences are checked below, for one page only.
  if (from) where.push(sql`(atUtcMs >= ${bound(from)} OR endAtUtc > ${bound(from)})`);
  if (to) where.push(sql`atUtcMs < ${bound(to)}`);

  const order = query.sort === 'date'
    ? sql`atUtcMs IS NULL, atUtcMs, componentType, id`
    : sql`CASE WHEN ${term} = '' THEN 0
               WHEN calvora_fold(summary) = ${term} THEN 0
               WHEN instr(calvora_fold(summary), ${term}) > 0 THEN 1 ELSE 2 END,
          updatedAt DESC, componentType, id`;

  const rows = db.all<Omit<SearchResult, 'isAllDay' | 'dueIsAllDay'> & {
    isAllDay: number; dateOnly: number; isSeries: number; durationMs: number | null;
  }>(sql`
    WITH candidates AS (
      SELECT e.id, e.object_id AS objectId, c.id AS calendarId, c.display_name AS calendarName,
             'VEVENT' AS componentType, e.summary, e.description, e.location,
             e.start_at_utc AS atUtcMs, e.is_all_day AS isAllDay, e.updated_at AS updatedAt,
             CASE WHEN e.has_recurrence THEN coalesce(e.recurrence_until_utc + e.end_at_utc - e.start_at_utc + ${DAY_MS},
               ${Number.MAX_SAFE_INTEGER}) ELSE e.end_at_utc END AS endAtUtc,
             NULL AS taskStatus, NULL AS dueAtUtc, e.is_all_day AS dateOnly,
             e.has_recurrence AND e.is_master AS isSeries, e.end_at_utc - e.start_at_utc AS durationMs
      FROM calendars c
      JOIN events e ON e.calendar_id = c.id
      JOIN calendar_objects o ON o.id = e.object_id AND o.calendar_id = c.id
      WHERE c.account_id = ${accountId} AND c.visible = 1 AND o.sync_status <> 'pending_delete'
      UNION ALL
      SELECT t.id, t.object_id, c.id, c.display_name, 'VTODO', t.summary, t.description, NULL,
             coalesce(t.due_at_utc, t.dtstart_utc), 0, t.updated_at, NULL, t.status, t.due_at_utc,
             t.due_at_utc IS NOT NULL AND calvora_due_is_date(o.raw_ics), 0, NULL
      FROM calendars c
      JOIN todos t ON t.calendar_id = c.id
      JOIN calendar_objects o ON o.id = t.object_id AND o.calendar_id = c.id
      WHERE c.account_id = ${accountId} AND o.sync_status <> 'pending_delete'
    )
    SELECT id, objectId, calendarId, calendarName, componentType, summary, atUtcMs, isAllDay, dateOnly,
           isSeries, durationMs
    FROM candidates
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY ${order}
    LIMIT ${MAX_RESULTS + 1} OFFSET ${query.offset}
  `);
  const hasMore = rows.length > MAX_RESULTS;
  const page = rows.slice(0, MAX_RESULTS);
  const seriesIds = page.filter((row) => row.isSeries).map((row) => row.objectId);
  const sources = new Map(seriesIds.length === 0 ? [] : db
    .select({ id: calendarObjects.id, rawIcs: calendarObjects.rawIcs, timezone: calendars.timezone })
    .from(calendarObjects)
    .innerJoin(calendars, eq(calendars.id, calendarObjects.calendarId))
    .where(inArray(calendarObjects.id, seriesIds))
    .all()
    .map((source) => [source.id, source]));

  const deadline = performance.now() + EXPANSION_BUDGET_MS;
  const results = page.flatMap(({ dateOnly, isSeries, durationMs, ...row }): SearchResult[] => {
    const result = {
      ...row,
      isAllDay: Boolean(row.isAllDay),
      ...(row.componentType === 'VTODO' && dateOnly ? { dueIsAllDay: true } : {}),
    };
    const source = isSeries ? sources.get(row.objectId) : undefined;
    if (!source || performance.now() > deadline) return [result];
    const occurrence = pickOccurrence(
      { rawIcs: source.rawIcs, calendarTimezone: source.timezone ?? 'UTC', durationMs: durationMs ?? 0 },
      from ?? now, { from, to },
    );
    if (occurrence) return [{ ...result, atUtcMs: occurrence.startUtcMs, isAllDay: occurrence.isAllDay }];
    // Every date can be excluded. Without a range the series is still listed by its first date, as stored.
    return from || to ? [] : [result];
  });
  // Pages follow the stored start of each series; inside a page the dates shown are in order.
  if (query.sort === 'date') {
    results.sort((a, b) => (a.atUtcMs ?? Infinity) === (b.atUtcMs ?? Infinity) ? 0
      : (a.atUtcMs ?? Infinity) - (b.atUtcMs ?? Infinity));
  }
  return { results, hasMore, ...(hasMore && { nextOffset: query.offset + MAX_RESULTS }) };
}
