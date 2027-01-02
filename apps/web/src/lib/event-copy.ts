import type { CalendarDto, EventOccurrenceDto } from '@calvora/shared';
import type { EventModalDraft } from '../components/event-modal/EventModal';
import { dateKeyToStartOfDayIso, formatDateKey, getZonedParts, isValidTimezone } from './datetime';
import { moveEventByDays } from './dnd';

function dayOf(ms: number, timezone: string): string {
  const { year, month, day } = getZonedParts(ms, timezone);
  return formatDateKey(year, month, day);
}

/** A new, unsaved event with the content of an existing one. */
export function copyDraft(
  event: EventOccurrenceDto, timezone: string, calendars: CalendarDto[], rrule: string | null = null,
): EventModalDraft {
  // Drafts hold all-day dates as local midnights, like a day selected in the grid.
  const toIso = (ms: number) => event.isAllDay
    ? dateKeyToStartOfDayIso(dayOf(ms, 'UTC'), timezone) : new Date(ms).toISOString();
  return {
    startIso: toIso(event.startUtcMs),
    endIso: toIso(event.endUtcMs),
    isAllDay: event.isAllDay,
    summary: event.summary,
    description: event.description ?? '',
    location: event.location ?? '',
    reminderMinutes: event.reminderMinutes,
    rrule,
    timezone: event.timezone && isValidTimezone(event.timezone) ? event.timezone : undefined,
    calendarId: calendars.find((c) => c.id === event.calendarId && c.supportsVevent && !c.readOnly)?.id,
  };
}

/** The same single event on another day, at the same local time and with the same duration. */
export function pasteDraft(
  event: EventOccurrenceDto, dateKey: string, timezone: string, calendars: CalendarDto[],
): EventModalDraft {
  const from = dayOf(event.startUtcMs, event.isAllDay ? 'UTC' : timezone);
  const { startIso, endIso } = moveEventByDays(event, from, dateKey, timezone);
  return copyDraft({ ...event, startUtcMs: Date.parse(startIso), endUtcMs: Date.parse(endIso) }, timezone, calendars);
}
