import { getLanguage, getLocale, t } from './i18n';

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0=Mon .. 6=Sun
}

export type WeekStart = 0 | 5 | 6; // Monday, Saturday or Sunday, numbered like ZonedDateParts.weekday
/** Agenda exists only in the browser; the server stores the other three as the default view. */
export type AppView = 'day' | 'week' | 'month' | 'agenda';
export const AGENDA_DAYS = 14;
export type TimeFormat = '24h' | '12h';

export const COMMON_TIMEZONES: readonly string[] = [
  'UTC',
  'Europe/Warsaw',
  'Europe/Berlin',
  'Europe/London',
  'Europe/Paris',
  'Europe/Prague',
  'Europe/Rome',
  'Europe/Madrid',
  'Europe/Amsterdam',
  'Europe/Zurich',
  'Europe/Kyiv',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Australia/Sydney',
  'Pacific/Auckland',
] as const;

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function detectBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && isValidTimezone(tz)) return tz;
  } catch {
    // ignore
  }
  return 'UTC';
}

export function getTimezoneOptions(currentTz?: string): string[] {
  const set = new Set<string>(COMMON_TIMEZONES);
  set.add(detectBrowserTimezone());
  if (currentTz && isValidTimezone(currentTz)) {
    set.add(currentTz);
  }
  return Array.from(set);
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  const safeTz = isValidTimezone(timeZone) ? timeZone : 'UTC';
  let fmt = formatterCache.get(safeTz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(safeTz, fmt);
  }
  return fmt;
}

export function getZonedParts(input: Date | number, timeZone: string): ZonedDateParts {
  const date = typeof input === 'number' ? new Date(input) : input;
  const parts = getPartsFormatter(timeZone).formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number.parseInt(part.value, 10);
        break;
      case 'month':
        month = Number.parseInt(part.value, 10);
        break;
      case 'day':
        day = Number.parseInt(part.value, 10);
        break;
      case 'hour':
        hour = Number.parseInt(part.value, 10) % 24;
        break;
      case 'minute':
        minute = Number.parseInt(part.value, 10);
        break;
      case 'second':
        second = Number.parseInt(part.value, 10);
        break;
      case 'weekday':
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
    }
  }

  return { year, month, day, hour, minute, second, weekday };
}

export function zonedDateTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
  second = 0,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = targetAsUtc;

  for (let i = 0; i < 3; i += 1) {
    const p = getZonedParts(guess, timeZone);
    const actualAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }

  return guess;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function parseDateKey(dateKey: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateKey.split('-').map((s) => Number.parseInt(s, 10));
  return { year: y || 1970, month: m || 1, day: d || 1 };
}

export function getTodayDateKey(timeZone: string, nowMs = Date.now()): string {
  const p = getZonedParts(nowMs, timeZone);
  return formatDateKey(p.year, p.month, p.day);
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const { year, month, day } = parseDateKey(dateKey);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addMonthsToDateKey(dateKey: string, deltaMonths: number): string {
  const { year, month, day } = parseDateKey(dateKey);
  const targetMonthIndex = month - 1 + deltaMonths;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTarget = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTarget);
  return formatDateKey(targetYear, normalizedMonth + 1, clampedDay);
}

export function getWeekdayForDateKey(dateKey: string): number {
  const { year, month, day } = parseDateKey(dateKey);
  const jsDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return (jsDay + 6) % 7;
}

function daysSinceWeekStart(dateKey: string, weekStart: WeekStart): number {
  return (getWeekdayForDateKey(dateKey) - weekStart + 7) % 7;
}

export function getStartOfWeekDateKey(dateKey: string, weekStart: WeekStart = 0): string {
  return addDaysToDateKey(dateKey, -daysSinceWeekStart(dateKey, weekStart));
}

export function getWeekDateKeys(anchorDateKey: string, weekStart: WeekStart = 0): string[] {
  const firstDay = getStartOfWeekDateKey(anchorDateKey, weekStart);
  return Array.from({ length: 7 }, (_, i) => addDaysToDateKey(firstDay, i));
}

export function getMonthGridDateKeys(anchorDateKey: string, weekStart: WeekStart = 0): string[] {
  const { year, month } = parseDateKey(anchorDateKey);
  const firstOfMonth = formatDateKey(year, month, 1);
  const gridStart = getStartOfWeekDateKey(firstOfMonth, weekStart);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const leadingDays = daysSinceWeekStart(firstOfMonth, weekStart);
  const totalCells = leadingDays + daysInMonth > 35 ? 42 : 35;
  return Array.from({ length: totalCells }, (_, i) => addDaysToDateKey(gridStart, i));
}

export function getDayBoundsUtcMs(dateKey: string, timeZone: string): { startMs: number; endMs: number } {
  const { year, month, day } = parseDateKey(dateKey);
  const next = parseDateKey(addDaysToDateKey(dateKey, 1));
  return {
    startMs: zonedDateTimeToUtcMs(year, month, day, 0, 0, timeZone),
    endMs: zonedDateTimeToUtcMs(next.year, next.month, next.day, 0, 0, timeZone),
  };
}

/** All-day events are calendar dates stored as UTC midnights, so they never shift with the display timezone. */
export function occursOnDay(
  event: { isAllDay: boolean; startUtcMs: number; endUtcMs: number },
  dateKey: string,
  timeZone: string,
): boolean {
  const { startMs, endMs } = getDayBoundsUtcMs(dateKey, event.isAllDay ? 'UTC' : timeZone);
  return event.endUtcMs > startMs && event.startUtcMs < endMs;
}

export function getViewRange(
  view: AppView,
  anchorDateKey: string,
  timeZone: string,
  weekStart: WeekStart = 0,
): { startIso: string; endIso: string; startMs: number; endMs: number; visibleDays: string[] } {
  const visibleDays =
    view === 'day'
      ? [anchorDateKey]
      : view === 'agenda'
        ? Array.from({ length: AGENDA_DAYS }, (_, i) => addDaysToDateKey(anchorDateKey, i))
      : view === 'week'
        ? getWeekDateKeys(anchorDateKey, weekStart)
        : getMonthGridDateKeys(anchorDateKey, weekStart);

  const firstKey = visibleDays[0]!;
  const lastKey = visibleDays[visibleDays.length - 1]!;
  const startMs = getDayBoundsUtcMs(firstKey, timeZone).startMs;
  const endMs = getDayBoundsUtcMs(lastKey, timeZone).endMs;

  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    startMs,
    endMs,
    visibleDays,
  };
}

export function formatTimeInTimezone(utcMs: number, timeZone: string, format: TimeFormat = '24h'): string {
  const p = getZonedParts(utcMs, timeZone);
  if (format === '12h') return `${p.hour % 12 || 12}:${pad2(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'}`;
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

export function formatHourLabel(hour: number, format: TimeFormat): string {
  return format === '12h' ? `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}` : `${pad2(hour)}:00`;
}

export function formatDateTimeInputValue(utcMs: number, timeZone: string): string {
  const p = getZonedParts(utcMs, timeZone);
  return `${formatDateKey(p.year, p.month, p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

export function parseDateTimeInputToIso(value: string, timeZone: string): string {
  const [datePart, timePart = '00:00'] = value.split('T');
  const { year, month, day } = parseDateKey(datePart || '1970-01-01');
  const [hourStr, minStr] = timePart.split(':');
  const hour = Number.parseInt(hourStr || '0', 10) || 0;
  const minute = Number.parseInt(minStr || '0', 10) || 0;
  const utcMs = zonedDateTimeToUtcMs(year, month, day, hour, minute, timeZone);
  return new Date(utcMs).toISOString();
}

export function dateKeyToStartOfDayIso(dateKey: string, timeZone: string): string {
  const { startMs } = getDayBoundsUtcMs(dateKey, timeZone);
  return new Date(startMs).toISOString();
}

export function formatHeaderRangeLabel(
  view: AppView,
  anchorDateKey: string,
  timeZone: string,
  weekStart: WeekStart = 0,
): string {
  const safeTz = isValidTimezone(timeZone) ? timeZone : 'UTC';
  if (view === 'day') {
    const { startMs } = getDayBoundsUtcMs(anchorDateKey, safeTz);
    return new Intl.DateTimeFormat(getLocale(), {
      timeZone: safeTz,
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(startMs + 12 * 3600_000));
  }
  if (view === 'month') {
    const { year, month } = parseDateKey(anchorDateKey);
    const mid = zonedDateTimeToUtcMs(year, month, 15, 12, 0, safeTz);
    return new Intl.DateTimeFormat(getLocale(), {
      timeZone: safeTz,
      month: 'long',
      year: 'numeric',
    }).format(new Date(mid));
  }
  const days = getViewRange(view, anchorDateKey, safeTz, weekStart).visibleDays;
  const f = parseDateKey(days[0]!);
  const l = parseDateKey(days[days.length - 1]!);
  const firstMid = zonedDateTimeToUtcMs(f.year, f.month, f.day, 12, 0, safeTz);
  const lastMid = zonedDateTimeToUtcMs(l.year, l.month, l.day, 12, 0, safeTz);
  if (getLanguage() === 'pl') {
    return new Intl.DateTimeFormat('pl-PL', {
      timeZone: safeTz, day: 'numeric', month: 'short', year: 'numeric',
    }).formatRange(firstMid, lastMid);
  }
  const monthFmt = new Intl.DateTimeFormat(getLocale(), { timeZone: safeTz, month: 'short' });
  const firstMonth = monthFmt.format(new Date(firstMid));
  const lastMonth = monthFmt.format(new Date(lastMid));

  if (f.year === l.year && f.month === l.month) {
    return `${firstMonth} ${f.day} – ${l.day}, ${f.year}`;
  }
  if (f.year === l.year) {
    return `${firstMonth} ${f.day} – ${lastMonth} ${l.day}, ${f.year}`;
  }
  return `${firstMonth} ${f.day}, ${f.year} – ${lastMonth} ${l.day}, ${l.year}`;
}

export function formatShortDayLabel(dateKey: string): { weekday: string; day: number } {
  const { year, month, day } = parseDateKey(dateKey);
  const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const weekday = new Intl.DateTimeFormat(getLocale(), {
    timeZone: 'UTC',
    weekday: 'short',
  }).format(dt);
  return { weekday, day };
}

export function formatRelativeSyncTime(timestampMs: number | null): string {
  if (!timestampMs) return t('Never synced');
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 10) return t('Just now');
  if (diffSec < 60) return t('{count}s ago', { count: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('{count}m ago', { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('{count}h ago', { count: diffHr });
  return new Date(timestampMs).toLocaleDateString(getLanguage() === 'pl' ? 'pl-PL' : undefined);
}

export interface PositionedEvent<T> {
  item: T;
  startMin: number;
  endMin: number;
  column: number;
  totalColumns: number;
}

// The grid always displays local clock hours, even on 23/25-hour days.
export function minuteOnDay(ms: number, dayStartMs: number, dayEndMs: number, timezone: string): number {
  if (ms <= dayStartMs) return 0;
  if (ms >= dayEndMs) return 1440;
  if (dayEndMs - dayStartMs === 86_400_000) return (ms - dayStartMs) / 60_000;
  const { hour, minute, second } = getZonedParts(ms, timezone);
  return hour * 60 + minute + second / 60;
}

export function layoutDayEvents<T extends { startUtcMs: number; endUtcMs: number }>(
  items: T[],
  dayStartMs: number,
  dayEndMs: number,
  timezone = 'UTC',
): PositionedEvent<T>[] {
  const normalized = items
    .filter((item) => item.endUtcMs > dayStartMs && item.startUtcMs < dayEndMs)
    .map((item) => {
      const startMin = minuteOnDay(item.startUtcMs, dayStartMs, dayEndMs, timezone);
      const rawEndMin = minuteOnDay(item.endUtcMs, dayStartMs, dayEndMs, timezone);
      const endMin = Math.min(1440, Math.max(startMin + 15, rawEndMin));
      return { item, startMin, endMin };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  const positioned: PositionedEvent<T>[] = [];
  let cluster: Array<{ item: T; startMin: number; endMin: number; column: number }> = [];
  let clusterEnd = -1;
  let columnEndTimes: number[] = [];

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const totalColumns = Math.max(1, columnEndTimes.length);
    for (const entry of cluster) {
      positioned.push({
        item: entry.item,
        startMin: entry.startMin,
        endMin: entry.endMin,
        column: entry.column,
        totalColumns,
      });
    }
    cluster = [];
    columnEndTimes = [];
    clusterEnd = -1;
  };

  for (const ev of normalized) {
    if (cluster.length > 0 && ev.startMin >= clusterEnd) {
      flushCluster();
    }

    let assignedCol = -1;
    for (let c = 0; c < columnEndTimes.length; c += 1) {
      if (columnEndTimes[c]! <= ev.startMin) {
        assignedCol = c;
        break;
      }
    }
    if (assignedCol === -1) {
      assignedCol = columnEndTimes.length;
      columnEndTimes.push(ev.endMin);
    } else {
      columnEndTimes[assignedCol] = ev.endMin;
    }

    cluster.push({ ...ev, column: assignedCol });
    clusterEnd = Math.max(clusterEnd, ev.endMin);
  }

  flushCluster();
  return positioned;
}
