import { describe, expect, it } from 'vitest';
import {
  HOUR_HEIGHT,
  TODO_DRAG_MIME,
  computeDroppedTodoRange,
  computeMovedEventRange,
  computeResizedEventRange,
  parseDraggedTodo,
  serializeDraggedTodo,
  snapMinutes,
  yToSnappedMinutes,
} from './dnd';
import { formatTimeInTimezone } from './datetime';

describe('dnd helpers', () => {
  it('does not lengthen a short appointment when moving it', () => {
    const range = computeMovedEventRange({
      originalStartMs: 0, originalEndMs: 5 * 60_000,
      targetDateKey: '2026-03-29', targetStartMinutes: 600, timezone: 'Europe/Warsaw',
    });
    expect(range.startIso).toBe('2026-03-29T08:00:00.000Z');
    expect(range.endIso).toBe('2026-03-29T08:05:00.000Z');
  });

  it('keeps the selected slot when a task runs past midnight', () => {
    const range = computeDroppedTodoRange({
      targetDateKey: '2026-06-10', targetStartMinutes: 1425, estimatedMinutes: 90, timezone: 'UTC',
    });
    expect(range.startIso).toBe('2026-06-10T23:45:00.000Z');
    expect(range.endIso).toBe('2026-06-11T01:15:00.000Z');
    expect(range.endMinutes).toBe(1440);
  });

  it('snaps minutes to 15-minute increments and clamps bounds', () => {
    expect(snapMinutes(7)).toBe(0);
    expect(snapMinutes(8)).toBe(15);
    expect(snapMinutes(52)).toBe(45);
    expect(snapMinutes(53)).toBe(60);
    expect(snapMinutes(-25)).toBe(0);
    expect(snapMinutes(2000)).toBe(1425);
  });

  it('converts vertical pixel offsets to snapped minutes', () => {
    expect(yToSnappedMinutes(9.5 * HOUR_HEIGHT)).toBe(570);
    expect(yToSnappedMinutes(9.2 * HOUR_HEIGHT)).toBe(555);
  });

  it('moves an event across days while preserving duration and timezone', () => {
    const originalStartMs = Date.parse('2026-06-10T08:00:00.000Z'); // 10:00 Europe/Warsaw
    const originalEndMs = Date.parse('2026-06-10T09:30:00.000Z'); // 90 min

    const moved = computeMovedEventRange({
      originalStartMs,
      originalEndMs,
      targetDateKey: '2026-06-12',
      targetStartMinutes: 14 * 60 + 20, // snaps to 14:15
      timezone: 'Europe/Warsaw',
    });

    expect(moved.startMinutes).toBe(14 * 60 + 15);
    expect(moved.endUtcMs - moved.startUtcMs).toBe(90 * 60_000);
    expect(formatTimeInTimezone(moved.startUtcMs, 'Europe/Warsaw')).toBe('14:15');
    expect(formatTimeInTimezone(moved.endUtcMs, 'Europe/Warsaw')).toBe('15:45');
  });

  it('resizes an event with a 15-minute minimum duration and 24:00 ceiling', () => {
    const startUtcMs = Date.parse('2026-06-10T08:00:00.000Z'); // 10:00 Europe/Warsaw

    const extended = computeResizedEventRange({
      startUtcMs,
      startMinutesOnDay: 600,
      dateKey: '2026-06-10',
      targetEndMinutes: 600 + 88, // snaps to 11:30
      timezone: 'Europe/Warsaw',
    });
    expect(formatTimeInTimezone(extended.endUtcMs, 'Europe/Warsaw')).toBe('11:30');
    expect(extended.endUtcMs - extended.startUtcMs).toBe(90 * 60_000);

    const clampedMin = computeResizedEventRange({
      startUtcMs,
      startMinutesOnDay: 600,
      dateKey: '2026-06-10',
      targetEndMinutes: 590,
      timezone: 'Europe/Warsaw',
    });
    expect(clampedMin.endUtcMs - clampedMin.startUtcMs).toBe(15 * 60_000);

    const toMidnight = computeResizedEventRange({
      startUtcMs,
      startMinutesOnDay: 600,
      dateKey: '2026-06-10',
      targetEndMinutes: 1500,
      timezone: 'Europe/Warsaw',
    });
    expect(toMidnight.endMinutes).toBe(1440);
    expect(toMidnight.endIso).toBe('2026-06-10T22:00:00.000Z');
  });

  it('computes time-block range for dropped VTODO using estimatedMinutes', () => {
    const range = computeDroppedTodoRange({
      targetDateKey: '2026-06-10',
      targetStartMinutes: 11 * 60 + 8, // snaps to 11:15
      estimatedMinutes: 45,
      timezone: 'Europe/Warsaw',
    });

    expect(formatTimeInTimezone(range.startUtcMs, 'Europe/Warsaw')).toBe('11:15');
    expect(formatTimeInTimezone(range.endUtcMs, 'Europe/Warsaw')).toBe('12:00');
    expect(range.endUtcMs - range.startUtcMs).toBe(45 * 60_000);
  });

  it('serializes and parses dragged VTODO payload safely', () => {
    const serialized = serializeDraggedTodo({
      uid: 'todo-123',
      calendarId: 'cal-1',
      summary: 'Review RFC 4791',
      estimatedMinutes: 45,
    });

    const fromCustomMime = parseDraggedTodo({
      getData: (type: string) => (type === TODO_DRAG_MIME ? serialized : ''),
    });
    expect(fromCustomMime).toEqual({
      uid: 'todo-123',
      calendarId: 'cal-1',
      summary: 'Review RFC 4791',
      estimatedMinutes: 45,
    });

    const fromPlainTextFallback = parseDraggedTodo({
      getData: (type: string) => (type === 'text/plain' ? serialized : ''),
    });
    expect(fromPlainTextFallback?.uid).toBe('todo-123');

    const invalid = parseDraggedTodo({
      getData: () => 'not-json',
    });
    expect(invalid).toBeNull();
  });
});
