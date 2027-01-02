import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { readReminders, readTodoReminders, setReminders } from '../alarms.js';
import { createEventIcs, createTodoIcs, mutateEventIcs, mutateTodoIcs } from '../mutator.js';
import { expandCalendarObjectEvents } from '../recurrence.js';

function event(...alarms: string[][]): ICAL.Component {
  return ICAL.Component.fromString([
    'BEGIN:VEVENT', 'UID:alarm@example.org', 'DTSTAMP:20280101T100000Z', 'DTSTART:20280420T100000Z',
    ...alarms.flatMap(lines => ['BEGIN:VALARM', ...lines, 'END:VALARM']), 'END:VEVENT',
  ].join('\r\n'));
}

const display = (trigger: string) => ['ACTION:DISPLAY', 'DESCRIPTION:Prepare', trigger];

describe('event reminders', () => {
  it('changes one occurrence without changing the series, and keeps reminders when omitted', () => {
    const expand = (rawIcs: string) => expandCalendarObjectEvents({
      objectId: 'object', calendarId: 'calendar', etag: null, syncStatus: 'synced', rawIcs,
      rangeStartUtcMs: Date.parse('2028-04-19T00:00:00Z'), rangeEndUtcMs: Date.parse('2028-04-25T00:00:00Z'),
      targetTimezone: 'UTC',
    }).map(occurrence => occurrence.reminderMinutes);
    const series = createEventIcs({
      uid: 'series@example.org', summary: 'Series', start: '2028-04-20T10:00:00Z', end: '2028-04-20T11:00:00Z',
      isAllDay: false, timezone: 'UTC', rrule: 'FREQ=DAILY;COUNT=3', reminderMinutes: [15],
    });
    expect(expand(series)).toEqual([[15], [15], [15]]);
    const single = mutateEventIcs(series, {
      scope: 'this', recurrenceId: '2028-04-21T10:00:00Z', reminderMinutes: [60],
    });
    expect(expand(single)).toEqual([[15], [60], [15]]);
    const renamed = mutateEventIcs(single, { scope: 'all', summary: 'Renamed' });
    expect(expand(renamed)).toEqual([[15], [60], [15]]);
    expect(expand(mutateEventIcs(renamed, { scope: 'all', reminderMinutes: [] }))).toEqual([[], [60], []]);
  });

  it('reads simple reminders in order without duplicates', () => {
    const component = event(display('TRIGGER:-P1D'), display('TRIGGER;RELATED=START:-PT15M'),
      display('TRIGGER:-PT15M'), display('TRIGGER:PT0S'));
    expect(readReminders(component)).toEqual({ reminderMinutes: [0, 15, 1440], otherAlarms: 0 });
  });

  it.each([
    ['audio', ['ACTION:AUDIO', 'TRIGGER:-PT15M']],
    ['email', ['ACTION:EMAIL', 'DESCRIPTION:Body', 'SUMMARY:Mail', 'TRIGGER:-PT15M']],
    ['end-relative', display('TRIGGER;RELATED=END:-PT15M')],
    ['absolute', display('TRIGGER;VALUE=DATE-TIME:20280420T090000Z')],
    ['after start', display('TRIGGER:PT15M')],
    ['repeating', [...display('TRIGGER:-PT15M'), 'REPEAT:2', 'DURATION:PT5M']],
    ['sub-minute', display('TRIGGER:-PT90S')],
  ])('preserves an unsupported %s alarm when reminders change', (_label, alarm) => {
    const component = event(alarm);
    const before = component.getFirstSubcomponent('valarm')!.toString();
    expect(readReminders(component)).toEqual({ reminderMinutes: [], otherAlarms: 1 });
    setReminders(component, [10]);
    expect(readReminders(component)).toEqual({ reminderMinutes: [10], otherAlarms: 1 });
    setReminders(component, []);
    expect(component.getAllSubcomponents('valarm').map(String)).toEqual([before]);
  });

  it('keeps custom properties of unchanged reminders and removes only deselected ones', () => {
    const component = event([...display('TRIGGER:-PT15M'), 'X-KEEP:yes'], display('TRIGGER:-PT30M'));
    setReminders(component, [15, 60, 60]);
    expect(readReminders(component)).toEqual({ reminderMinutes: [15, 60], otherAlarms: 0 });
    expect(component.toString()).toContain('X-KEEP:yes');
    expect(component.getAllSubcomponents('valarm')).toHaveLength(2);
  });

  it('writes display alarms that survive a round trip', () => {
    const component = event();
    setReminders(component, [0, 1440]);
    const restored = ICAL.Component.fromString(component.toString());
    expect(readReminders(restored)).toEqual({ reminderMinutes: [0, 1440], otherAlarms: 0 });
    for (const alarm of restored.getAllSubcomponents('valarm')) {
      expect(alarm.getFirstPropertyValue('action')).toBe('DISPLAY');
      expect(alarm.getFirstPropertyValue('description')).toBeTruthy();
    }
  });
});

function todo(dates: string[], ...alarms: string[][]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', 'BEGIN:VTODO', 'UID:todo@example.org',
    'DTSTAMP:20280101T100000Z', ...dates, ...alarms.flatMap(lines => ['BEGIN:VALARM', ...lines, 'END:VALARM']),
    'END:VTODO', 'END:VCALENDAR'].join('\r\n');
}

describe('task reminders', () => {
  const START = 'DTSTART:20280420T080000Z';
  const DUE = 'DUE:20280420T100000Z';

  it('writes triggers relative to the due date', () => {
    const ics = createTodoIcs({
      uid: 'todo@example.org', summary: 'Task', due: '2028-04-20T00:00:00.000Z', dueIsAllDay: true, reminderMinutes: [15, 1440],
    });
    expect(ics).toMatch(/^TRIGGER;RELATED=END:-PT15M\r?$/m);
    expect(ics).toMatch(/^TRIGGER;RELATED=END:-P1D\r?$/m);
    expect(readTodoReminders(ics)).toEqual({ reminderMinutes: [15, 1440], otherAlarms: 0 });
  });

  it.each([
    ['END with a start', [START, DUE], 'TRIGGER;RELATED=END:-PT15M', [15], 0],
    ['START with a start', [START, DUE], 'TRIGGER:-PT15M', [], 1],
    ['START without a start', [DUE], 'TRIGGER:-PT15M', [15], 0],
    ['END without a due date', [START, 'DURATION:PT1H'], 'TRIGGER;RELATED=END:-PT15M', [], 1],
    ['absolute', [DUE], 'TRIGGER;VALUE=DATE-TIME:20280420T090000Z', [], 1],
  ])('reads %s', (_label, dates, trigger, reminderMinutes, otherAlarms) => {
    expect(readTodoReminders(todo(dates, display(trigger)))).toEqual({ reminderMinutes, otherAlarms });
  });

  it('keeps alarms it cannot edit, and all alarms when reminders are omitted', () => {
    const ics = todo([START, DUE], [...display('TRIGGER;RELATED=END:-PT15M'), 'X-KEEP:yes'],
      display('TRIGGER:-PT5M'), ['ACTION:AUDIO', 'TRIGGER;RELATED=END:-PT1M']);
    const moved = mutateTodoIcs(ics, { due: '2028-04-21T10:00:00.000Z' });
    expect(readTodoReminders(moved)).toEqual({ reminderMinutes: [15], otherAlarms: 2 });
    expect(moved).toContain('X-KEEP:yes');
    const cleared = mutateTodoIcs(ics, { reminderMinutes: [] });
    expect(readTodoReminders(cleared)).toEqual({ reminderMinutes: [], otherAlarms: 2 });
  });

  it('removes only alarms left without an anchor when the due date is cleared', () => {
    const alarms = [display('TRIGGER;RELATED=END:-PT15M'), ['ACTION:AUDIO', 'TRIGGER;RELATED=END:-PT1M'],
      display('TRIGGER:-PT5M'), display('TRIGGER;VALUE=DATE-TIME:20280420T090000Z')];
    const withStart = mutateTodoIcs(todo([START, DUE], ...alarms), { due: null });
    expect(withStart).not.toContain('RELATED=END');
    expect(readTodoReminders(withStart).otherAlarms).toBe(2);
    expect(readTodoReminders(mutateTodoIcs(todo([DUE], ...alarms), { due: null })).otherAlarms).toBe(1);
  });

  it('rejects reminders without a due date and never leaves DURATION next to DUE', () => {
    expect(() => createTodoIcs({ uid: 'a', summary: 'a', reminderMinutes: [5] })).toThrow('due date');
    expect(() => mutateTodoIcs(todo([DUE]), { due: null, reminderMinutes: [5] })).toThrow('due date');
    const ics = mutateTodoIcs(todo([START, 'DURATION:PT1H']), { due: '2028-04-20T10:00:00.000Z', reminderMinutes: [5] });
    expect(ics).not.toContain('DURATION:');
    expect(readTodoReminders(ics).reminderMinutes).toEqual([5]);
  });
});
