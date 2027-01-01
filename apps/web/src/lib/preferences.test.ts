import { describe, expect, it } from 'vitest';
import {
  formatHeaderRangeLabel, formatHourLabel, formatTimeInTimezone, getMonthGridDateKeys, getViewRange, getWeekDateKeys,
} from './datetime';
import { parsePreferences } from './preferences';

describe('display preferences', () => {
  it('falls back to Monday and 24-hour time for missing or damaged values', () => {
    const defaults = { weekStart: 0, timeFormat: '24h' };
    for (const raw of [null, 'null', '{', '[]', '{"weekStart":3,"timeFormat":"36h"}']) {
      expect(parsePreferences(raw)).toEqual(defaults);
    }
    expect(parsePreferences('{"weekStart":6,"timeFormat":"12h"}')).toEqual({ weekStart: 6, timeFormat: '12h' });
  });

  it.each([
    [0, '2026-06-08', '2026-06-14'],
    [5, '2026-06-06', '2026-06-12'],
    [6, '2026-06-07', '2026-06-13'],
  ] as const)('starts the week on weekday %i', (weekStart, first, last) => {
    const days = getWeekDateKeys('2026-06-10', weekStart);
    expect([days[0], days[6]]).toEqual([first, last]);
    expect(getViewRange('week', '2026-06-10', 'Europe/Warsaw', weekStart).visibleDays).toEqual(days);
  });

  it('keeps the first and last day on their own week', () => {
    expect(getWeekDateKeys('2026-06-07', 6)[0]).toBe('2026-06-07');
    expect(getWeekDateKeys('2026-06-06', 6)[6]).toBe('2026-06-06');
  });

  it.each([
    [0, '2026-07-27', 42],
    [5, '2026-08-01', 35],
    [6, '2026-07-26', 42],
  ] as const)('covers the whole month when weeks start on weekday %i', (weekStart, first, length) => {
    const days = getMonthGridDateKeys('2026-08-15', weekStart);
    expect(days[0]).toBe(first);
    expect(days).toHaveLength(length);
    expect(days).toContain('2026-08-31');
  });

  it('labels the displayed week', () => {
    expect(formatHeaderRangeLabel('week', '2026-06-10', 'UTC', 6)).toBe('Jun 7 – 13, 2026');
  });

  it('formats midnight, noon and afternoon in both clocks', () => {
    const at = (time: string) => Date.parse(`2026-06-10T${time}:00Z`);
    expect(['00:05', '12:00', '15:30'].map((time) => formatTimeInTimezone(at(time), 'UTC', '12h')))
      .toEqual(['12:05 AM', '12:00 PM', '3:30 PM']);
    expect(formatTimeInTimezone(at('15:30'), 'UTC')).toBe('15:30');
    expect([formatHourLabel(9, '24h'), formatHourLabel(9, '12h'), formatHourLabel(12, '12h')])
      .toEqual(['09:00', '9 AM', '12 PM']);
  });
});
