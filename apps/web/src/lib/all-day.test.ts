import { describe, expect, it } from 'vitest';
import { getWeekDateKeys, occursOnDay } from './datetime';

const shownOn = (isAllDay: boolean, start: string, end: string, timezone: string) =>
  getWeekDateKeys('2026-06-10').filter((day) =>
    occursOnDay({ isAllDay, startUtcMs: Date.parse(start), endUtcMs: Date.parse(end) }, day, timezone));

describe('all-day events', () => {
  it.each(['UTC', 'Europe/Warsaw', 'America/New_York', 'Pacific/Auckland'])('stay on their own dates in %s', (tz) => {
    expect(shownOn(true, '2026-06-10T00:00:00Z', '2026-06-11T00:00:00Z', tz)).toEqual(['2026-06-10']);
    expect(shownOn(true, '2026-06-10T00:00:00Z', '2026-06-12T00:00:00Z', tz)).toEqual(['2026-06-10', '2026-06-11']);
  });

  it('still places timed events by the display timezone', () => {
    expect(shownOn(false, '2026-06-10T22:30:00Z', '2026-06-10T23:00:00Z', 'Europe/Warsaw')).toEqual(['2026-06-11']);
    expect(shownOn(false, '2026-06-10T22:30:00Z', '2026-06-10T23:00:00Z', 'America/New_York')).toEqual(['2026-06-10']);
  });
});
