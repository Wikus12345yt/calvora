import { describe, expect, it } from 'vitest';
import { addMonthsToDateKey, getViewRange, layoutDayEvents } from './datetime';

describe('calendar views', () => {
  it.each(['2026-03-29', '2026-10-25'])('keeps 10:00 aligned to the grid on %s', (date) => {
    const zone = 'Europe/Warsaw';
    const { startMs, endMs } = getViewRange('day', date, zone);
    const startUtcMs = Date.parse(date + (date.includes('-03-') ? 'T08:00:00Z' : 'T09:00:00Z'));
    const [slot] = layoutDayEvents([{ startUtcMs, endUtcMs: startUtcMs + 3_600_000 }], startMs, endMs, zone);
    expect(slot?.startMin).toBe(600);
    expect(slot?.endMin).toBe(660);
  });

  it('starts on Monday and ends at the next local Monday across New Year', () => {
    const week = getViewRange('week', '2025-01-01', 'Europe/Warsaw');
    expect(week.visibleDays).toHaveLength(7);
    expect(week.visibleDays[0]).toBe('2024-12-30');
    expect(week.visibleDays[6]).toBe('2025-01-05');
    expect(week.startIso).toBe('2024-12-29T23:00:00.000Z');
    expect(week.endIso).toBe('2025-01-05T23:00:00.000Z');
  });

  it.each([
    ['2026-03-29', 23],
    ['2026-10-25', 25],
  ] as const)('uses the full local day on %s in Warsaw', (date, hours) => {
    const { startMs, endMs } = getViewRange('day', date, 'Europe/Warsaw');
    expect(endMs - startMs).toBe(hours * 3_600_000);
  });

  it('includes the last weekend of a six-row month and clamps leap-day navigation', () => {
    const month = getViewRange('month', '2025-03-01', 'UTC');
    expect(month.visibleDays).toHaveLength(42);
    expect(month.visibleDays[41]).toBe('2025-04-06');
    expect(addMonthsToDateKey('2024-03-31', -1)).toBe('2024-02-29');
  });

  it('clips overnight events and separates overlaps but not adjacent slots', () => {
    const items = [[-60, 0], [-10, 60], [30, 60], [60, 90], [1440, 1500]] as const;
    const slots = layoutDayEvents(
      items.map(([start, end]) => ({ startUtcMs: start * 60_000, endUtcMs: end * 60_000 })),
      0,
      86_400_000,
    );
    expect(slots.map(({ startMin, column, totalColumns }) => [startMin, column, totalColumns]))
      .toEqual([[0, 0, 2], [30, 1, 2], [60, 0, 1]]);
  });
});
