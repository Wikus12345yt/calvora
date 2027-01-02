import type { EventOccurrenceDto, TodoDto } from '@calvora/shared';
import { dateKeyToStartOfDayIso, getTodayDateKey, type TimeFormat } from './datetime';
import { getLanguage } from './i18n';
import { isOpenTask } from './tasks';

// Deliver slightly late reminders after timer throttling or a short sleep, but not stale ones.
export const MAX_DELAY_MS = 15 * 60_000;

/** An event occurrence or an open task that can remind. */
export interface ReminderItem {
  id: string;
  calendarId: string;
  title: string;
  /** Event start or task due time in UTC milliseconds, or a date, which begins at midnight in the display timezone. */
  start: number | string;
  reminderMinutes: number[];
}

export interface DueReminder {
  tag: string;
  item: ReminderItem;
}

// All-day events and due dates are stored at UTC midnight.
const startOf = (utcMs: number, isAllDay: boolean) => (isAllDay ? getTodayDateKey('UTC', utcMs) : utcMs);

export function eventItems(occurrences: EventOccurrenceDto[]): ReminderItem[] {
  return occurrences
    // A new event has a temporary ID until the server confirms it.
    .filter((event) => event.status !== 'CANCELLED' && event.syncStatus !== 'pending_create')
    .map((event) => ({
      id: event.id,
      calendarId: event.calendarId,
      title: event.summary,
      start: startOf(event.startUtcMs, event.isAllDay),
      reminderMinutes: event.reminderMinutes,
    }));
}

export function taskItems(todos: TodoDto[]): ReminderItem[] {
  return todos.flatMap((todo) => (todo.dueAtUtc === null || !isOpenTask(todo) || todo.syncStatus !== 'synced' ? [] : [{
    id: `task:${todo.objectId}`,
    calendarId: todo.calendarId,
    title: todo.summary,
    start: startOf(todo.dueAtUtc, todo.dueIsAllDay),
    reminderMinutes: todo.reminderMinutes,
  }]));
}

/** Reminders due after the previous check, up to and including now. */
export function findDueReminders(
  items: ReminderItem[],
  previousCheckMs: number,
  nowMs: number,
  timezone: string,
): DueReminder[] {
  const afterMs = Math.max(previousCheckMs, nowMs - MAX_DELAY_MS);
  const due: DueReminder[] = [];
  for (const item of items) {
    if (item.reminderMinutes.length === 0) continue;
    const startMs = typeof item.start === 'number'
      ? item.start : Date.parse(dateKeyToStartOfDayIso(item.start, timezone));
    for (const minutes of item.reminderMinutes) {
      const atMs = startMs - minutes * 60_000;
      if (atMs > afterMs && atMs <= nowMs) due.push({ tag: `calvora:${item.id}:${atMs}`, item });
    }
  }
  return due;
}

export function formatReminderTime(time: number | string, timezone: string, timeFormat: TimeFormat): string {
  const isDate = typeof time === 'string';
  return new Intl.DateTimeFormat(getLanguage() === 'pl' ? 'pl-PL' : undefined, {
    dateStyle: 'medium',
    ...(isDate ? {} : { timeStyle: 'short' as const, hour12: timeFormat === '12h' }),
    timeZone: isDate ? 'UTC' : timezone,
  }).format(isDate ? Date.parse(time) : time);
}
