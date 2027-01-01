import type { EventOccurrenceDto } from '@calvora/shared';
import { dateKeyToStartOfDayIso, getTodayDateKey } from './datetime';

// Deliver slightly late reminders after timer throttling or a short sleep, but not stale ones.
export const MAX_DELAY_MS = 15 * 60_000;

export interface DueReminder {
  tag: string;
  occurrence: EventOccurrenceDto;
  startMs: number;
}

/** All-day events are stored at UTC midnight, but start at midnight in the display timezone. */
function localStartMs(occurrence: EventOccurrenceDto, timezone: string): number {
  if (!occurrence.isAllDay) return occurrence.startUtcMs;
  return Date.parse(dateKeyToStartOfDayIso(getTodayDateKey('UTC', occurrence.startUtcMs), timezone));
}

/** Reminders due after the previous check, up to and including now. */
export function findDueReminders(
  occurrences: EventOccurrenceDto[],
  previousCheckMs: number,
  nowMs: number,
  timezone: string,
): DueReminder[] {
  const afterMs = Math.max(previousCheckMs, nowMs - MAX_DELAY_MS);
  const due: DueReminder[] = [];
  for (const occurrence of occurrences) {
    // A new event has a temporary ID until the server confirms it.
    if (occurrence.status === 'CANCELLED' || occurrence.syncStatus === 'pending_create') continue;
    const startMs = localStartMs(occurrence, timezone);
    for (const minutes of occurrence.reminderMinutes) {
      const atMs = startMs - minutes * 60_000;
      if (atMs > afterMs && atMs <= nowMs) {
        due.push({ tag: `calvora:${occurrence.id}:${atMs}`, occurrence, startMs });
      }
    }
  }
  return due;
}
