import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReminderItem } from './notifications';
import { parseReminderDefaults, reminderDefaults } from './reminder-defaults';
import {
  advanceReminders, clearReminderHistory, dismissReminder, MAX_ENTRIES, parseReminderHistory, reminderHistory,
  snoozeReminder, type ReminderEntry, type ReminderSources,
} from './reminder-history';

const now = Date.parse('2028-04-20T10:00:00Z');
const minute = 60_000;
const event: ReminderItem = { id: 'e', calendarId: 'c', title: 'Meeting', start: now, reminderMinutes: [0] };
const task: ReminderItem = { ...event, id: 'task:t', title: 'Report', start: '2028-04-20' };
const sources = (patch: Partial<ReminderSources> = {}): ReminderSources =>
  ({ events: [event], tasks: [task], hiddenCalendarIds: [], ...patch });
const entry = (patch: Partial<ReminderEntry> = {}): ReminderEntry => ({
  id: 'e:1', itemId: 'e', calendarId: 'c', title: 'Meeting', start: now, firedAt: now, snoozedUntil: null, doneAt: null, ...patch,
});

function fakeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('reminder history', () => {
  it('adds a due reminder once, also when another tab already added it', () => {
    const first = advanceReminders([], [{ tag: 'e:1', item: event }], sources(), now);
    expect(first.entries).toEqual([entry()]);
    expect(first.fired.map(({ tag }) => tag)).toEqual(['e:1']);
    const second = advanceReminders(first.entries, [{ tag: 'e:1', item: event }], sources(), now);
    expect(second.entries).toBe(first.entries);
    expect(second.fired).toEqual([]);
  });

  it('wakes a snoozed reminder once under a new tag', () => {
    const snoozed = [entry({ snoozedUntil: now + 5 * minute })];
    expect(advanceReminders(snoozed, [], sources(), now + 4 * minute).entries).toBe(snoozed);
    const awake = advanceReminders(snoozed, [], sources(), now + 6 * minute);
    expect(awake.fired).toHaveLength(1);
    expect(awake.fired[0]!.tag).not.toBe('e:1');
    expect(awake.entries).toEqual([entry({ firedAt: now + 6 * minute })]);
    expect(advanceReminders(awake.entries, [], sources(), now + 7 * minute).fired).toEqual([]);
  });

  it.each([
    ['a deleted event', entry(), sources({ events: [] })],
    ['a moved event', entry(), sources({ events: [{ ...event, start: now + minute }] })],
    ['a finished task', entry({ itemId: 'task:t', start: '2028-04-20' }), sources({ tasks: [] })],
    ['a task with a new date', entry({ itemId: 'task:t', start: '2028-04-19' }), sources()],
  ])('drops the snooze of %s', (_label, base, current) => {
    const result = advanceReminders([{ ...base, snoozedUntil: now - 1 }], [], current, now);
    expect(result.fired).toEqual([]);
    expect(result.entries).toMatchObject([{ snoozedUntil: null, doneAt: now }]);
  });

  it('keeps a snooze while its data is loading or its calendar is hidden', () => {
    const snoozed = [entry({ snoozedUntil: now - 1 })];
    expect(advanceReminders(snoozed, [], sources({ events: null }), now).entries).toBe(snoozed);
    expect(advanceReminders(snoozed, [], sources({ events: [], hiddenCalendarIds: ['c'] }), now).entries).toBe(snoozed);
  });

  it('ignores damaged stored values and limits the history, keeping waiting reminders', () => {
    for (const raw of [null, '', '{', '{}', 'null', '[null, 1, {}]']) expect(parseReminderHistory(raw)).toEqual([]);
    const bad = [{ title: 5 }, { start: '2028-99-99' }, { start: 1e300 }, { firedAt: null }, { snoozedUntil: 'x' }];
    expect(parseReminderHistory(JSON.stringify([entry(), ...bad.map((patch) => ({ ...entry({ id: 'x' }), ...patch }))])))
      .toEqual([entry()]);
    const many = Array.from({ length: MAX_ENTRIES + 10 }, (_, i) => entry({ id: `done:${i}`, firedAt: now + i, doneAt: now }));
    const bounded = parseReminderHistory(JSON.stringify([...many, entry({ id: 'waiting', firedAt: 0 })]));
    expect(bounded).toHaveLength(MAX_ENTRIES);
    expect(bounded[0]!.id).toBe('waiting');
  });

  it('saves snoozes, dismissals and clearing per account', () => {
    vi.useFakeTimers({ now });
    const storage = fakeStorage();
    vi.stubGlobal('localStorage', storage);
    const stored = (account: string) => parseReminderHistory(storage.getItem(`calvora-reminders:${account}`));
    reminderHistory.update('a', () => [entry(), entry({ id: 'e:2' })]);
    reminderHistory.update('b', () => [entry()]);
    snoozeReminder('a', 'e:1', 10);
    dismissReminder('a', 'e:2');
    expect(stored('a')).toEqual([entry({ snoozedUntil: now + 10 * minute }), entry({ id: 'e:2', doneAt: now })]);
    clearReminderHistory('a');
    expect(stored('a')).toHaveLength(1);
    // A change from another tab is not overwritten.
    storage.setItem('calvora-reminders:a', JSON.stringify([entry({ id: 'other' })]));
    dismissReminder('a', 'e:1');
    expect(stored('a')).toEqual([entry({ id: 'other' })]);
    reminderHistory.clear('a');
    expect(storage.getItem('calvora-reminders:a')).toBeNull();
    expect(reminderHistory.get('a')).toEqual([]);
    expect(stored('b')).toEqual([entry()]);
  });
});

describe('default reminders', () => {
  it('are off by default and drop damaged values', () => {
    const off = { timed: [], allDay: [], task: [] };
    for (const raw of [null, '{', 'null', '5', '{"timed":"x"}']) expect(parseReminderDefaults(raw)).toEqual(off);
    expect(parseReminderDefaults('{"timed":[30,5,5,-1,1.5,"9",99999999],"task":[0]}')).toEqual({ timed: [5, 30], allDay: [], task: [0] });
  });

  // Last: a failed write makes the store keep values in memory from then on.
  it('work until the page closes when storage is full', () => {
    vi.stubGlobal('localStorage', { ...fakeStorage(), setItem: () => { throw new Error('full'); } });
    reminderDefaults.update('a', (current) => ({ ...current, timed: [15] }));
    reminderDefaults.update('a', (current) => ({ ...current, task: [60] }));
    expect(reminderDefaults.get('a')).toEqual({ timed: [15], allDay: [], task: [60] });
  });
});
