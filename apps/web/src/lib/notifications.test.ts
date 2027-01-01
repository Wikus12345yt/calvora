import type { EventOccurrenceDto } from '@calvora/shared';
import { describe, expect, it } from 'vitest';
import { findDueReminders, MAX_DELAY_MS } from './notifications';

const start = Date.parse('2028-04-20T10:00:00Z');
const minute = 60_000;

function occurrence(patch: Partial<EventOccurrenceDto> = {}): EventOccurrenceDto {
  return {
    id: 'event', objectId: 'event', calendarId: 'calendar', uid: 'event@example.org', etag: null,
    syncStatus: 'synced', summary: 'Meeting', description: null, location: null, status: null,
    isAllDay: false, timezone: 'UTC', start: '2028-04-20T10:00:00Z', end: '2028-04-20T11:00:00Z',
    startUtcMs: start, endUtcMs: start + 60 * minute, isRecurring: false, recurrenceId: null,
    rrule: null, linkedTodoUid: null, reminderMinutes: [15], otherAlarms: 0, ...patch,
  };
}

describe('due reminders', () => {
  const due = start - 15 * minute;

  it('reports each reminder in exactly one check', () => {
    const events = [occurrence()];
    expect(findDueReminders(events, due - 2 * minute, due - 1, 'UTC')).toEqual([]);
    expect(findDueReminders(events, due - 1, due, 'UTC')).toHaveLength(1);
    expect(findDueReminders(events, due, due + minute, 'UTC')).toEqual([]);
  });

  it('delivers a short delay but drops a stale reminder', () => {
    const events = [occurrence()];
    expect(findDueReminders(events, due - minute, due + MAX_DELAY_MS - 1, 'UTC')).toHaveLength(1);
    expect(findDueReminders(events, due - minute, due + MAX_DELAY_MS, 'UTC')).toEqual([]);
  });

  it('skips cancelled and unconfirmed events', () => {
    const events = [occurrence({ status: 'CANCELLED' }), occurrence({ syncStatus: 'pending_create' })];
    expect(findDueReminders(events, due - 1, due, 'UTC')).toEqual([]);
  });

  it('uses local midnight for all-day events', () => {
    const events = [occurrence({
      isAllDay: true, startUtcMs: Date.parse('2028-04-20T00:00:00Z'), reminderMinutes: [0],
    })];
    const midnight = Date.parse('2028-04-19T22:00:00Z');
    expect(findDueReminders(events, midnight - 1, midnight, 'Europe/Warsaw')).toHaveLength(1);
  });

  it('gives separate reminders separate tags', () => {
    const events = [occurrence({ reminderMinutes: [10, 15] })];
    const tags = findDueReminders(events, due - 1, due + 5 * minute, 'UTC').map((item) => item.tag);
    expect(new Set(tags).size).toBe(2);
  });
});
