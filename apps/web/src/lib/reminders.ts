const UNITS: Array<[minutes: number, name: string]> = [
  [10_080, 'week'],
  [1440, 'day'],
  [60, 'hour'],
  [1, 'minute'],
];

export function formatReminder(minutes: number): string {
  if (minutes === 0) return 'At start time';
  const [size, name] = UNITS.find(([unit]) => minutes % unit === 0) ?? [1, 'minute'];
  const count = minutes / size;
  return `${count} ${name}${count === 1 ? '' : 's'} before`;
}

/**
 * Returns the reminders to send, or undefined when they were not edited.
 * Omitting them stops an edit to a whole series from copying one occurrence's reminders.
 */
export function changedReminders(before: number[], after: number[]): number[] | undefined {
  const unchanged = before.length === after.length && before.every((item) => after.includes(item));
  return unchanged ? undefined : after;
}
