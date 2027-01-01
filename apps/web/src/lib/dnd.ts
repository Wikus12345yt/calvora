import {
  addDaysToDateKey, formatDateKey, getDayBoundsUtcMs, getZonedParts, minuteOnDay, parseDateKey, zonedDateTimeToUtcMs,
} from './datetime';

export const HOUR_HEIGHT = 56;
export const SNAP_MINUTES = 15;
export const MIN_DURATION_MINUTES = 15;
export const MINUTES_PER_DAY = 24 * 60;
export const TODO_DRAG_MIME = 'application/x-calvora-todo';

export interface DraggedTodoPayload {
  uid: string;
  calendarId: string;
  summary: string;
  estimatedMinutes: number;
}

export interface ComputedTimeRange {
  startIso: string;
  endIso: string;
  startUtcMs: number;
  endUtcMs: number;
  startMinutes: number;
  endMinutes: number;
}

export type EventTimes = Pick<ComputedTimeRange, 'startIso' | 'endIso'>;

export function snapMinutes(
  rawMinutes: number,
  step = SNAP_MINUTES,
  min = 0,
  max = MINUTES_PER_DAY - MIN_DURATION_MINUTES,
): number {
  const snapped = Math.round(rawMinutes / step) * step;
  return Math.max(min, Math.min(max, snapped));
}

export function yToSnappedMinutes(
  offsetY: number,
  hourHeight = HOUR_HEIGHT,
  step = SNAP_MINUTES,
  max = MINUTES_PER_DAY - MIN_DURATION_MINUTES,
): number {
  const rawMinutes = (offsetY / hourHeight) * 60;
  return snapMinutes(rawMinutes, step, 0, max);
}

export function dateKeyMinutesToUtcMs(
  dateKey: string,
  minutesFromMidnight: number,
  timezone: string,
): number {
  if (minutesFromMidnight >= MINUTES_PER_DAY) {
    const extraMinutes = minutesFromMidnight - MINUTES_PER_DAY;
    const { endMs } = getDayBoundsUtcMs(dateKey, timezone);
    return endMs + extraMinutes * 60_000;
  }
  const clamped = Math.max(0, Math.floor(minutesFromMidnight));
  const { year, month, day } = parseDateKey(dateKey);
  const hour = Math.floor(clamped / 60);
  const minute = clamped % 60;
  return zonedDateTimeToUtcMs(year, month, day, hour, minute, timezone);
}

export function computeMovedEventRange(params: {
  originalStartMs: number;
  originalEndMs: number;
  targetDateKey: string;
  targetStartMinutes: number;
  timezone: string;
}): ComputedTimeRange {
  const durationMs = params.originalEndMs - params.originalStartMs;
  return timedRange(params.targetDateKey, params.targetStartMinutes, durationMs, params.timezone);
}

function timedRange(dateKey: string, minutes: number, durationMs: number, timezone: string): ComputedTimeRange {
  const startMinutes = snapMinutes(minutes);
  const startUtcMs = dateKeyMinutesToUtcMs(dateKey, startMinutes, timezone);
  const endUtcMs = startUtcMs + durationMs;
  const bounds = getDayBoundsUtcMs(dateKey, timezone);
  return {
    startIso: new Date(startUtcMs).toISOString(),
    endIso: new Date(endUtcMs).toISOString(),
    startUtcMs,
    endUtcMs,
    startMinutes: minuteOnDay(startUtcMs, bounds.startMs, bounds.endMs, timezone),
    endMinutes: minuteOnDay(endUtcMs, bounds.startMs, bounds.endMs, timezone),
  };
}

/** Shift an event by whole calendar days, keeping its local start time and its duration. */
export function moveEventByDays(
  event: { isAllDay: boolean; startUtcMs: number; endUtcMs: number },
  fromDateKey: string,
  toDateKey: string,
  timezone: string,
): EventTimes {
  const utcDay = (key: string) => getDayBoundsUtcMs(key, 'UTC').startMs;
  const days = Math.round((utcDay(toDateKey) - utcDay(fromDateKey)) / 86_400_000);
  const tz = event.isAllDay ? 'UTC' : timezone;
  const p = getZonedParts(event.startUtcMs, tz);
  const { year, month, day } = parseDateKey(addDaysToDateKey(formatDateKey(p.year, p.month, p.day), days));
  const startMs = zonedDateTimeToUtcMs(year, month, day, p.hour, p.minute, tz, p.second);
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(startMs + event.endUtcMs - event.startUtcMs).toISOString(),
  };
}

export function computeResizedEventRange(params: {
  startUtcMs: number;
  startMinutesOnDay: number;
  dateKey: string;
  targetEndMinutes: number;
  timezone: string;
}): ComputedTimeRange {
  const minEndMinutes = Math.min(MINUTES_PER_DAY, params.startMinutesOnDay + MIN_DURATION_MINUTES);
  const endMinutes = snapMinutes(
    params.targetEndMinutes,
    SNAP_MINUTES,
    minEndMinutes,
    MINUTES_PER_DAY,
  );
  const candidateEndUtcMs = dateKeyMinutesToUtcMs(params.dateKey, endMinutes, params.timezone);
  const endUtcMs = Math.max(params.startUtcMs + MIN_DURATION_MINUTES * 60_000, candidateEndUtcMs);

  return {
    startIso: new Date(params.startUtcMs).toISOString(),
    endIso: new Date(endUtcMs).toISOString(),
    startUtcMs: params.startUtcMs,
    endUtcMs,
    startMinutes: params.startMinutesOnDay,
    endMinutes,
  };
}

export function computeDroppedTodoRange(params: {
  targetDateKey: string;
  targetStartMinutes: number;
  estimatedMinutes: number;
  timezone: string;
}): ComputedTimeRange {
  const durationMinutes = Math.max(5, Math.min(MINUTES_PER_DAY, params.estimatedMinutes || 30));
  return timedRange(params.targetDateKey, params.targetStartMinutes, durationMinutes * 60_000, params.timezone);
}

export function serializeDraggedTodo(todo: DraggedTodoPayload): string {
  return JSON.stringify(todo);
}

let activeDraggedTodo: DraggedTodoPayload | null = null;

export function setActiveDraggedTodo(todo: DraggedTodoPayload | null): void {
  activeDraggedTodo = todo;
}

export function getActiveDraggedTodo(): DraggedTodoPayload | null {
  return activeDraggedTodo;
}

export function parseDraggedTodo(
  dataTransfer: Pick<DataTransfer, 'getData'> | null,
): DraggedTodoPayload | null {
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(TODO_DRAG_MIME) || dataTransfer.getData('text/plain');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraggedTodoPayload>;
    if (
      typeof parsed.uid === 'string' &&
      parsed.uid.length > 0 &&
      typeof parsed.calendarId === 'string' &&
      parsed.calendarId.length > 0 &&
      typeof parsed.summary === 'string'
    ) {
      return {
        uid: parsed.uid,
        calendarId: parsed.calendarId,
        summary: parsed.summary,
        estimatedMinutes:
          typeof parsed.estimatedMinutes === 'number' && Number.isFinite(parsed.estimatedMinutes)
            ? parsed.estimatedMinutes
            : 30,
      };
    }
  } catch {
    return null;
  }
  return null;
}
