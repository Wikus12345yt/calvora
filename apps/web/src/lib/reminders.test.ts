import { describe, expect, it } from 'vitest';
import { changedReminders, formatReminder } from './reminders';

describe('reminder helpers', () => {
  it.each([
    [0, 'At start time'],
    [1, '1 minute before'],
    [15, '15 minutes before'],
    [60, '1 hour before'],
    [90, '90 minutes before'],
    [2880, '2 days before'],
    [10_080, '1 week before'],
  ])('formats %i minutes', (minutes, label) => {
    expect(formatReminder(minutes)).toBe(label);
  });

  it('omits unedited reminders but sends an explicit removal', () => {
    expect(changedReminders([5, 15], [15, 5])).toBeUndefined();
    expect(changedReminders([], [])).toBeUndefined();
    expect(changedReminders([5], [])).toEqual([]);
    expect(changedReminders([5], [10])).toEqual([10]);
  });
});
