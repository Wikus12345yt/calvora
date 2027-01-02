import { t, tn } from './i18n';

const UNITS: Array<[minutes: number, label: 'weeks before' | 'days before' | 'hours before' | 'minutes before']> = [
  [10_080, 'weeks before'],
  [1440, 'days before'],
  [60, 'hours before'],
  [1, 'minutes before'],
];

export function formatReminder(minutes: number, task = false): string {
  if (minutes === 0) return task ? t('At due time') : t('At start time');
  const [size, label] = UNITS.find(([unit]) => minutes % unit === 0) ?? [1, 'minutes before'];
  return tn(label, minutes / size);
}

/**
 * Returns the reminders to send, or undefined when they were not edited.
 * Omitting them stops an edit to a whole series from copying one occurrence's reminders.
 */
export function changedReminders(before: number[], after: number[]): number[] | undefined {
  const unchanged = before.length === after.length && before.every((item) => after.includes(item));
  return unchanged ? undefined : after;
}
