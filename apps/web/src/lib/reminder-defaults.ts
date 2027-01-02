import { MAX_REMINDER_MINUTES, MAX_REMINDERS } from '@calvora/shared';
import { accountStore } from './account-store';

/** Reminders prefilled in new items only. Empty by default. */
export interface ReminderDefaults {
  timed: number[];
  allDay: number[];
  task: number[];
}

function minutes(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const valid = value.filter((item): item is number =>
    Number.isInteger(item) && item >= 0 && item <= MAX_REMINDER_MINUTES);
  return [...new Set(valid)].sort((a, b) => a - b).slice(0, MAX_REMINDERS);
}

export function parseReminderDefaults(raw: string | null): ReminderDefaults {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? 'null');
  } catch {
    // Damaged values are replaced by the next change.
  }
  const saved = (value ?? {}) as Partial<Record<keyof ReminderDefaults, unknown>>;
  return { timed: minutes(saved.timed), allDay: minutes(saved.allDay), task: minutes(saved.task) };
}

export const reminderDefaults = accountStore('calvora-reminder-defaults:', parseReminderDefaults);
