import { expect, it } from 'vitest';
import type { CalendarDto, EventOccurrenceDto } from '@calvora/shared';
import { copyDraft, pasteDraft } from './event-copy';

const event = (patch: Partial<EventOccurrenceDto> = {}) => ({
  id: 'o::1', objectId: 'o', calendarId: 'work', uid: 'u', etag: 'e', syncStatus: 'synced',
  summary: 'Standup', description: 'Notes', location: null, status: 'CANCELLED', isAllDay: false,
  timezone: 'Europe/Warsaw', start: '', end: '', isRecurring: true, recurrenceId: '2027-03-10T08:00:00.000Z',
  startUtcMs: Date.UTC(2027, 2, 10, 8), endUtcMs: Date.UTC(2027, 2, 10, 9, 30), rrule: 'FREQ=DAILY',
  linkedTodoUid: 'todo', reminderMinutes: [15], otherAlarms: 1, ...patch,
}) as EventOccurrenceDto;
const calendars = [{ id: 'work', supportsVevent: true, readOnly: false }] as CalendarDto[];

it('pastes at the same local time across a clock change, without the rule', () => {
  expect(pasteDraft(event(), '2027-03-31', 'Europe/Warsaw', calendars)).toEqual({
    startIso: '2027-03-31T07:00:00.000Z', endIso: '2027-03-31T08:30:00.000Z', isAllDay: false,
    summary: 'Standup', description: 'Notes', location: '', reminderMinutes: [15], rrule: null,
    timezone: 'Europe/Warsaw', calendarId: 'work',
  });
});

it.each(['America/New_York', 'Europe/Warsaw', 'Pacific/Auckland'])('pastes all-day events as whole days in %s', (timezone) => {
  const days = event({ isAllDay: true, timezone: null, startUtcMs: Date.UTC(2027, 2, 10), endUtcMs: Date.UTC(2027, 2, 12) });
  const draft = pasteDraft(days, '2027-03-27', timezone, calendars);
  const day = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  expect([day(draft.startIso), day(draft.endIso)]).toEqual(['2027-03-27 00:00', '2027-03-29 00:00']);
});

it('leaves the calendar open when the original one cannot be written', () => {
  expect(copyDraft(event(), 'UTC', [{ ...calendars[0]!, readOnly: true }]).calendarId).toBeUndefined();
  expect(copyDraft(event(), 'UTC', calendars, 'FREQ=DAILY').rrule).toBe('FREQ=DAILY');
});
