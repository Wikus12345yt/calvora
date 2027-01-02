import { describe, expect, it } from 'vitest';
import { moveEventByDays } from './dnd';

const event = (start: string, end: string, isAllDay = false) =>
  ({ isAllDay, startUtcMs: Date.parse(start), endUtcMs: Date.parse(end) });

describe('moving events between days', () => {
  it.each([
    ['2026-10-20', '2026-10-27', '2026-10-20T08:00:00.000Z', '2026-10-20T09:30:00.000Z', '2026-10-27T09:00:00.000Z', '2026-10-27T10:30:00.000Z'],
    ['2026-03-24', '2026-03-31', '2026-03-24T09:00:00.000Z', '2026-03-24T10:30:00.000Z', '2026-03-31T08:00:00.000Z', '2026-03-31T09:30:00.000Z'],
  ])('keeps local time and duration across a clock change (%s to %s)', (from, to, start, end, startIso, endIso) => {
    expect(moveEventByDays(event(start, end), from, to, 'Europe/Warsaw')).toEqual({ startIso, endIso });
  });

  it('moves a multi-day event by the distance from the grabbed day', () => {
    expect(moveEventByDays(event('2026-06-10T20:00:00Z', '2026-06-12T08:00:00Z'), '2026-06-11', '2026-06-09', 'UTC'))
      .toEqual({ startIso: '2026-06-08T20:00:00.000Z', endIso: '2026-06-10T08:00:00.000Z' });
  });

  it.each(['Europe/Warsaw', 'America/New_York'])('keeps all-day events on UTC midnights in %s', (tz) => {
    expect(moveEventByDays(event('2026-10-20T00:00:00Z', '2026-10-22T00:00:00Z', true), '2026-10-21', '2026-11-02', tz))
      .toEqual({ startIso: '2026-11-01T00:00:00.000Z', endIso: '2026-11-03T00:00:00.000Z' });
  });
});
