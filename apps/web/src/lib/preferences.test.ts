import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatHeaderRangeLabel, formatHourLabel, formatTimeInTimezone, getMonthGridDateKeys, getViewRange, getWeekDateKeys,
} from './datetime';
import {
  assignToGroup, calendarSections, getCalendarPreferences, moveCalendar, orderCalendars, parseCalendarPreferences, parsePreferences,
  updateCalendarPreferences, visibilityChanges, visibilityToRestore, withDefaultFirst,
} from './preferences';

describe('display preferences', () => {
  it('falls back to Monday and 24-hour time for missing or damaged values', () => {
    const defaults = { weekStart: 0, timeFormat: '24h' };
    for (const raw of [null, 'null', '{', '[]', '{"weekStart":3,"timeFormat":"36h"}']) {
      expect(parsePreferences(raw)).toEqual(defaults);
    }
    expect(parsePreferences('{"weekStart":6,"timeFormat":"12h"}')).toEqual({ weekStart: 6, timeFormat: '12h' });
  });

  it.each([
    [0, '2026-06-08', '2026-06-14'],
    [5, '2026-06-06', '2026-06-12'],
    [6, '2026-06-07', '2026-06-13'],
  ] as const)('starts the week on weekday %i', (weekStart, first, last) => {
    const days = getWeekDateKeys('2026-06-10', weekStart);
    expect([days[0], days[6]]).toEqual([first, last]);
    expect(getViewRange('week', '2026-06-10', 'Europe/Warsaw', weekStart).visibleDays).toEqual(days);
  });

  it('keeps the first and last day on their own week', () => {
    expect(getWeekDateKeys('2026-06-07', 6)[0]).toBe('2026-06-07');
    expect(getWeekDateKeys('2026-06-06', 6)[6]).toBe('2026-06-06');
  });

  it.each([
    [0, '2026-07-27', 42],
    [5, '2026-08-01', 35],
    [6, '2026-07-26', 42],
  ] as const)('covers the whole month when weeks start on weekday %i', (weekStart, first, length) => {
    const days = getMonthGridDateKeys('2026-08-15', weekStart);
    expect(days[0]).toBe(first);
    expect(days).toHaveLength(length);
    expect(days).toContain('2026-08-31');
  });

  it('labels the displayed week', () => {
    expect(formatHeaderRangeLabel('week', '2026-06-10', 'UTC', 6)).toBe('Jun 7 – 13, 2026');
  });

  it('formats midnight, noon and afternoon in both clocks', () => {
    const at = (time: string) => Date.parse(`2026-06-10T${time}:00Z`);
    expect(['00:05', '12:00', '15:30'].map((time) => formatTimeInTimezone(at(time), 'UTC', '12h')))
      .toEqual(['12:05 AM', '12:00 PM', '3:30 PM']);
    expect(formatTimeInTimezone(at('15:30'), 'UTC')).toBe('15:30');
    expect([formatHourLabel(9, '24h'), formatHourLabel(9, '12h'), formatHourLabel(12, '12h')])
      .toEqual(['09:00', '9 AM', '12 PM']);
  });
});

describe('calendar preferences', () => {
  const list = (...ids: string[]) => ids.map((id) => ({ id, visible: true }));
  const ids = (calendars: Array<{ id: string }>) => calendars.map((calendar) => calendar.id).join('');
  const empty = { order: [], groups: [], eventCalendarId: null, taskCalendarId: null, previousVisibility: null };
  afterEach(() => vi.unstubAllGlobals());

  it('ignores damaged stored values and keeps the valid ones', () => {
    for (const raw of [null, 'null', '{', '[]', '7', '{"order":"a","eventCalendarId":3,"taskCalendarId":"","previousVisibility":{"a":"yes"}}']) {
      expect(parseCalendarPreferences(raw), String(raw)).toEqual(empty);
    }
    expect(parseCalendarPreferences('{"order":["b",5,null,"b","a"],"taskCalendarId":"a","previousVisibility":[]}'))
      .toEqual({ ...empty, order: ['b', 'a'], taskCalendarId: 'a' });
  });

  it('stores choices per account and survives blocked storage', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
    updateCalendarPreferences('first', { order: ['b', 'a'], eventCalendarId: 'b' });
    expect(getCalendarPreferences('second')).toEqual(empty);
    updateCalendarPreferences('second', { order: ['c'] });
    expect(getCalendarPreferences('first')).toEqual({ ...empty, order: ['b', 'a'], eventCalendarId: 'b' });
    expect([...stored.keys()]).toEqual(['calvora-calendars:first', 'calvora-calendars:second']);

    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    updateCalendarPreferences('third', { taskCalendarId: 'x' });
    expect(getCalendarPreferences('third').taskCalendarId).toBe('x');
  });

  it('orders known calendars, appends new ones and ignores removed ones', () => {
    expect(ids(orderCalendars(list('a', 'b', 'c', 'd'), ['c', 'gone', 'a']))).toBe('cabd');
    expect(moveCalendar(list('a', 'b', 'c'), 'b', -1).join('')).toBe('bac');
    expect(moveCalendar(list('a', 'b', 'c'), 'b', 1).join('')).toBe('acb');
    expect(moveCalendar(list('a', 'b', 'c'), 'a', -1).join('')).toBe('abc');
    expect(moveCalendar(list('a', 'b', 'c'), 'c', 1).join('')).toBe('abc');
  });

  it('ignores damaged groups and keeps a calendar in one group only', () => {
    const groups = (value: unknown) => parseCalendarPreferences(JSON.stringify({ groups: value })).groups;
    for (const value of ['x', {}, [null, 3, 'a', {}, { id: 'g' }, { id: 'g', name: '  ' }, { id: 4, name: 'Work' }]]) {
      expect(groups(value)).toEqual([]);
    }
    expect(groups([
      { id: 'g', name: ' Work ', collapsed: 'yes', calendarIds: ['a', 7, 'a'] },
      { id: 'g', name: 'Same id', calendarIds: ['b'] },
      { id: 'h', name: 'Home', collapsed: true, calendarIds: ['a', 'c'] },
      { id: 'i', name: 'Empty', calendarIds: 'c' },
    ])).toEqual([
      { id: 'g', name: 'Work', collapsed: false, calendarIds: ['a'] },
      { id: 'h', name: 'Home', collapsed: true, calendarIds: ['c'] },
      { id: 'i', name: 'Empty', collapsed: false, calendarIds: [] },
    ]);
  });

  it('shows groups first, ignores calendars that disappeared and moves within a group', () => {
    const group = (id: string, ...calendarIds: string[]) => ({ id, name: id, collapsed: true, calendarIds });
    const view = (calendars: Array<{ id: string }>, groups: ReturnType<typeof group>[]) =>
      calendarSections(calendars, groups).map((section) => `${section.group?.id ?? '-'}:${ids(section.calendars)}`);
    const all = list('a', 'b', 'c', 'd');
    expect(view(all, [])).toEqual(['-:abcd']);
    expect(view([], [])).toEqual(['-:']);
    const groups = [group('g', 'd', 'gone', 'b'), group('h')];
    expect(view(all, groups)).toEqual(['g:bd', 'h:', '-:ac']);
    expect(view(list('b'), groups)).toEqual(['g:b', 'h:']);

    // The sidebar passes calendars in the order it shows them.
    const shown = calendarSections(all, groups).flatMap((section) => section.calendars);
    expect(view(orderCalendars(all, moveCalendar(shown, 'd', -1)), groups)).toEqual(['g:db', 'h:', '-:ac']);

    const assigned = assignToGroup(groups, all, 'b', 'h');
    expect(assigned).toEqual([group('g', 'd'), { ...group('h', 'b'), collapsed: false }]);
    expect(assignToGroup(assigned, all, 'b', null)).toEqual([group('g', 'd'), { ...group('h'), collapsed: false }]);
  });

  it('puts the default first and falls back when it disappears or becomes read-only', () => {
    const calendars = [{ id: 'a', readOnly: false }, { id: 'b', readOnly: false }, { id: 'c', readOnly: true }];
    const target = (defaultId: string | null) => withDefaultFirst(calendars, defaultId).find((cal) => !cal.readOnly)?.id;
    expect([target('b'), target('c'), target('gone'), target(null)]).toEqual(['b', 'a', 'a', 'a']);
  });

  it('returns from "show only" to the earlier visibility without touching new calendars', () => {
    const before = [{ id: 'a', visible: true }, { id: 'b', visible: false }, { id: 'c', visible: true }];
    const previous = visibilityToRestore(before, null);
    const only = visibilityChanges(before, { a: false, b: true, c: false });
    expect(only).toEqual({ a: false, b: true, c: false });
    const solo = before.map((cal) => ({ ...cal, visible: only[cal.id]! }));
    // Going straight to another single calendar still returns to the original state.
    expect(visibilityToRestore(solo, previous)).toBe(previous);
    expect(visibilityChanges([...solo, { id: 'new', visible: true }], previous)).toEqual({ a: true, b: false, c: true });
    expect(visibilityChanges(before, previous)).toEqual({});
  });
});
