import type { CalendarDto, TodoDto, UpdateTodoRequest } from '@calvora/shared';
import { formatDateKey, getDayBoundsUtcMs, getTodayDateKey, getZonedParts, pad2 } from './datetime';
import { getLocale } from './i18n';

export type TaskFilter = 'open' | 'overdue' | 'completed' | 'all';
export type TaskSort = 'due' | 'priority' | 'title';

export function dueFields(todo: TodoDto, timezone: string) {
  if (todo.dueAtUtc === null) return { date: '', time: '' };
  // All-day deadlines are UTC midnights and must not shift with the display timezone.
  const p = getZonedParts(todo.dueAtUtc, todo.dueIsAllDay ? 'UTC' : timezone);
  return {
    date: formatDateKey(p.year, p.month, p.day),
    time: todo.dueIsAllDay ? '' : `${pad2(p.hour)}:${pad2(p.minute)}`,
  };
}

export const isOpenTask = (todo: TodoDto) => todo.status !== 'COMPLETED' && todo.status !== 'CANCELLED';

/** An all-day deadline passes when its date ends in the session timezone. */
export function isOverdue(todo: TodoDto, timezone: string, nowMs: number): boolean {
  if (todo.dueAtUtc === null || !isOpenTask(todo)) return false;
  return todo.dueIsAllDay
    ? dueFields(todo, timezone).date < getTodayDateKey(timezone, nowMs)
    : todo.dueAtUtc < nowMs;
}

export function canScheduleTask(todo: TodoDto, calendar: CalendarDto | undefined): boolean {
  return !!calendar && !calendar.readOnly && isOpenTask(todo) && todo.syncStatus === 'synced';
}

export function toggleDonePatch(todo: TodoDto): UpdateTodoRequest {
  const done = todo.status === 'COMPLETED';
  return {
    calendarId: todo.calendarId,
    etag: todo.etag,
    status: done ? 'NEEDS-ACTION' : 'COMPLETED',
    percentComplete: done ? 0 : 100,
  };
}

function dueOrder(todo: TodoDto, timezone: string): number {
  if (todo.dueAtUtc === null) return Number.MAX_SAFE_INTEGER;
  return todo.dueIsAllDay ? getDayBoundsUtcMs(dueFields(todo, timezone).date, timezone).startMs : todo.dueAtUtc;
}

export function selectTasks(
  todos: TodoDto[], filter: TaskFilter, sort: TaskSort, timezone: string, nowMs: number,
): TodoDto[] {
  const locale = getLocale();
  return todos
    .filter((todo) => filter === 'all' ? true
      : filter === 'completed' ? todo.status === 'COMPLETED'
      : filter === 'overdue' ? isOverdue(todo, timezone, nowMs)
      : isOpenTask(todo))
    .map((todo) => ({
      todo,
      done: Number(todo.status === 'COMPLETED'),
      due: dueOrder(todo, timezone),
      priority: todo.priority || 10, // 0 means undefined, so it goes after 9, the lowest.
    }))
    .sort((a, b) => a.done - b.done ||
      (sort === 'due' ? a.due - b.due : sort === 'priority' ? a.priority - b.priority || a.due - b.due : 0) ||
      a.todo.summary.localeCompare(b.todo.summary, locale) || a.due - b.due)
    .map(({ todo }) => todo);
}

/** Tasks for the listed days, plus earlier overdue ones while today is listed. */
export function agendaTasks(todos: TodoDto[], days: string[], timezone: string, nowMs: number) {
  const byDay = new Map<string, TodoDto[]>(days.map((day) => [day, []]));
  const overdue: TodoDto[] = [];
  const showOverdue = byDay.has(getTodayDateKey(timezone, nowMs));
  for (const todo of selectTasks(todos, 'all', 'due', timezone, nowMs)) {
    if (todo.dueAtUtc === null || todo.status === 'CANCELLED') continue;
    const day = byDay.get(dueFields(todo, timezone).date);
    if (day) day.push(todo);
    else if (showOverdue && isOverdue(todo, timezone, nowMs)) overdue.push(todo);
  }
  return { overdue, byDay };
}

/** RFC 5545: 1-4 high, 5 medium, 6-9 low, 0 undefined. */
export function priorityLabel(priority: number) {
  return priority === 0 ? 'No priority' : priority < 5 ? 'High' : priority === 5 ? 'Medium' : 'Low';
}

/** Comma-separated for editing; a comma inside a name is escaped so it survives a round trip. */
export const formatCategories = (categories: string[]) =>
  categories.map((name) => name.replace(/[\\,]/g, '\\$&')).join(', ');

export function parseCategories(text: string): string[] {
  const names = (text.match(/(?:\\.|[^,])+/g) ?? []).map((name) => name.replace(/\\(.)/g, '$1').trim());
  return [...new Set(names.filter(Boolean))];
}
