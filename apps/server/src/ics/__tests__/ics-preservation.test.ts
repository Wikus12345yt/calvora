import { describe, expect, it } from 'vitest';
import ICAL from 'ical.js';
import { parseCalendarObject } from '../parser.js';
import {
  createEventIcs,
  createTodoIcs,
  excludeOccurrenceIcs,
  mutateEventIcs,
  mutateTodoIcs,
} from '../mutator.js';

const APPLE_DAVX5_EVENT_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Apple Inc.//macOS 14.5//EN',
  'CALSCALE:GREGORIAN',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Warsaw',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:apple-event-001@icloud.com',
  'DTSTAMP:20260110T080000Z',
  'CREATED:20260101T080000Z',
  'LAST-MODIFIED:20260110T080000Z',
  'SEQUENCE:2',
  'SUMMARY:Architecture Review',
  'DESCRIPTION:Original agenda',
  'LOCATION:Room 404',
  'DTSTART;TZID=Europe/Warsaw:20260512T100000',
  'DTEND;TZID=Europe/Warsaw:20260512T110000',
  'ORGANIZER;CN="Alice Lead":mailto:alice@example.com',
  'ATTENDEE;CN="Bob Dev";PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:mailto:bob@example.com',
  'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-ADDRESS=Warsaw;X-TITLE=HQ:geo:52.2297,21.0122',
  'X-DAVX5-CUSTOM-META:keep-me-intact-42',
  'X-CUSTOM-VENDOR-FLAG:TRUE',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT15M',
  'DESCRIPTION:Reminder 15m before',
  'X-WR-ALARMUID:ALARM-9999-ABCD',
  'END:VALARM',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const RICH_TODO_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//DAVx5//Tasks.org//EN',
  'BEGIN:VTODO',
  'UID:todo-davx5-001',
  'DTSTAMP:20260110T080000Z',
  'SEQUENCE:1',
  'SUMMARY:Prepare release notes',
  'STATUS:NEEDS-ACTION',
  'PRIORITY:3',
  'PERCENT-COMPLETE:20',
  'X-OC-HIDESUBTASKS:1',
  'X-TASKS-ORG-COLOR:#ff5500',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT30M',
  'DESCRIPTION:Task due soon',
  'END:VALARM',
  'END:VTODO',
  'END:VCALENDAR',
].join('\r\n');

describe('ICS parsing and lossless round-trip preservation', () => {
  it('parses rich VEVENT payloads accurately without losing timezone metadata', () => {
    const parsed = parseCalendarObject(APPLE_DAVX5_EVENT_ICS, 'UTC');
    expect(parsed.componentType).toBe('VEVENT');
    expect(parsed.uid).toBe('apple-event-001@icloud.com');
    expect(parsed.events).toHaveLength(1);

    const master = parsed.events[0]!;
    expect(master.isMaster).toBe(true);
    expect(master.summary).toBe('Architecture Review');
    expect(master.location).toBe('Room 404');
    expect(master.timezone).toBe('Europe/Warsaw');
    // 2026-05-12 10:00 CEST (UTC+2) => 08:00Z
    expect(new Date(master.startAtUtc).toISOString()).toBe('2026-05-12T08:00:00.000Z');
    expect(new Date(master.endAtUtc).toISOString()).toBe('2026-05-12T09:00:00.000Z');
  });

  it('preserves VTIMEZONE, VALARM, ATTENDEE, ORGANIZER, and unknown X-* properties on surgical VEVENT mutation', () => {
    const updated = mutateEventIcs(APPLE_DAVX5_EVENT_ICS, {
      summary: 'Architecture Review (Updated)',
      location: 'Main Hall',
      start: '2026-05-12T11:30:00',
      end: '2026-05-12T12:30:00',
      timezone: 'Europe/Warsaw',
      nowMs: Date.UTC(2026, 4, 1, 12, 0, 0),
    });

    const vcal = new ICAL.Component(ICAL.parse(updated));
    expect(vcal.getFirstSubcomponent('vtimezone')).not.toBeNull();

    const vevent = vcal.getFirstSubcomponent('vevent')!;
    expect(vevent.getFirstPropertyValue('summary')).toBe('Architecture Review (Updated)');
    expect(vevent.getFirstPropertyValue('location')).toBe('Main Hall');
    expect(vevent.getFirstPropertyValue('description')).toBe('Original agenda');
    expect(vevent.getFirstPropertyValue('sequence')).toBe(3);

    // Unknown/third-party properties preserved verbatim
    expect(vevent.getFirstPropertyValue('x-davx5-custom-meta')).toBe('keep-me-intact-42');
    expect(vevent.getFirstPropertyValue('x-custom-vendor-flag')).toBe('TRUE');
    const appleLoc = vevent.getFirstProperty('x-apple-structured-location');
    expect(appleLoc).not.toBeNull();
    expect(appleLoc?.getParameter('x-title')).toBe('HQ');
    expect(appleLoc?.getFirstValue()).toBe('geo:52.2297,21.0122');

    // Organizer and Attendee preserved
    const organizer = vevent.getFirstProperty('organizer');
    expect(organizer?.getParameter('cn')).toBe('Alice Lead');
    expect(organizer?.getFirstValue()).toBe('mailto:alice@example.com');

    const attendee = vevent.getFirstProperty('attendee');
    expect(attendee?.getParameter('partstat')).toBe('ACCEPTED');
    expect(attendee?.getFirstValue()).toBe('mailto:bob@example.com');

    // Nested VALARM and its custom X-WR-ALARMUID preserved
    const valarm = vevent.getFirstSubcomponent('valarm');
    expect(valarm).not.toBeNull();
    expect(valarm?.getFirstPropertyValue('trigger')?.toString()).toBe('-PT15M');
    expect(valarm?.getFirstPropertyValue('x-wr-alarmuid')).toBe('ALARM-9999-ABCD');

    // Verify re-parse picks up updated time in UTC
    const reparsed = parseCalendarObject(updated, 'UTC');
    expect(new Date(reparsed.events[0]!.startAtUtc).toISOString()).toBe('2026-05-12T09:30:00.000Z');
    expect(new Date(reparsed.events[0]!.endAtUtc).toISOString()).toBe('2026-05-12T10:30:00.000Z');
  });

  it('preserves unknown X-* properties and VALARM when mutating VTODO', () => {
    const updated = mutateTodoIcs(RICH_TODO_ICS, {
      status: 'COMPLETED',
      estimatedMinutes: 45,
      nowMs: Date.UTC(2026, 4, 2, 9, 0, 0),
    });

    const vcal = new ICAL.Component(ICAL.parse(updated));
    const vtodo = vcal.getFirstSubcomponent('vtodo')!;
    expect(vtodo.getFirstPropertyValue('status')).toBe('COMPLETED');
    expect(vtodo.getFirstPropertyValue('percent-complete')).toBe(100);
    expect(vtodo.getFirstPropertyValue('completed')).not.toBeNull();
    expect(vtodo.getFirstPropertyValue('sequence')).toBe(2);
    expect(vtodo.getFirstPropertyValue('x-calvora-estimated-minutes')).toBe('45');

    // Third-party properties & VALARM preserved
    expect(vtodo.getFirstPropertyValue('x-oc-hidesubtasks')).toBe('1');
    expect(vtodo.getFirstPropertyValue('x-tasks-org-color')).toBe('#ff5500');
    expect(vtodo.getFirstSubcomponent('valarm')).not.toBeNull();

    const parsed = parseCalendarObject(updated, 'UTC');
    expect(parsed.componentType).toBe('VTODO');
    expect(parsed.todo?.status).toBe('COMPLETED');
    expect(parsed.todo?.estimatedMinutes).toBe(45);
  });

  it('creates valid VEVENT with linkedTodoUid and VTODO with categories', () => {
    const eventIcs = createEventIcs({
      uid: 'tb-event-1',
      summary: 'Deep work: release notes',
      start: '2026-05-15T09:00:00Z',
      end: '2026-05-15T10:30:00Z',
      isAllDay: false,
      timezone: 'UTC',
      linkedTodoUid: 'todo-davx5-001',
      nowMs: Date.UTC(2026, 4, 1, 0, 0, 0),
    });
    const parsedEvent = parseCalendarObject(eventIcs, 'UTC');
    expect(parsedEvent.events[0]?.linkedTodoUid).toBe('todo-davx5-001');

    const todoIcs = createTodoIcs({
      uid: 'todo-new-1',
      summary: 'Ship v0.1',
      priority: 1,
      estimatedMinutes: 60,
      categories: ['work', 'release'],
      nowMs: Date.UTC(2026, 4, 1, 0, 0, 0),
    });
    const parsedTodo = parseCalendarObject(todoIcs, 'UTC');
    expect(parsedTodo.todo?.categories).toEqual(['work', 'release']);
    expect(parsedTodo.todo?.estimatedMinutes).toBe(60);
  });

  it('adds EXDATE without duplicating when excluding an occurrence twice', () => {
    const recurring = createEventIcs({
      uid: 'rec-exdate-test',
      summary: 'Daily Standup',
      start: '2026-06-01T09:00:00Z',
      end: '2026-06-01T09:15:00Z',
      isAllDay: false,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;COUNT=5',
      nowMs: Date.UTC(2026, 4, 1, 0, 0, 0),
    });

    const once = excludeOccurrenceIcs(recurring, '2026-06-03T09:00:00.000Z');
    const twice = excludeOccurrenceIcs(once, '2026-06-03T09:00:00.000Z');

    const parsed = parseCalendarObject(twice, 'UTC');
    expect(parsed.events[0]?.exdates).toEqual(['2026-06-03T09:00:00.000Z']);
  });
});

it.each(['DUE;VALUE=DATE:20270113', 'DUE;TZID=Europe/Warsaw:20270113T153000', ''])(
  'keeps the original task deadline on a metadata-only patch (%s)', due => {
    const source = due ? RICH_TODO_ICS.replace('END:VTODO', `${due}\r\nEND:VTODO`) : RICH_TODO_ICS;
    const saved = mutateTodoIcs(source, { summary: 'Renamed', description: 'Updated' });
    expect(saved.split(/\r?\n/).filter(line => /^DUE[:;]/.test(line))).toEqual(due ? [due] : []);
  },
);

it('writes an all-day task deadline as DATE and a timed one as DATE-TIME', () => {
  const dueLines = (ics: string) => ics.split(/\r?\n/).filter(line => /^DUE[:;]/.test(line));
  const allDay = mutateTodoIcs(RICH_TODO_ICS, { due: '2027-01-14T00:00:00.000Z', dueIsAllDay: true });
  expect(dueLines(allDay)).toEqual(['DUE;VALUE=DATE:20270114']);
  const timed = mutateTodoIcs(allDay, { due: '2027-01-14T14:30:00.000Z', dueIsAllDay: false });
  expect(dueLines(timed)).toEqual(['DUE:20270114T143000Z']);
});

describe('task state and fields', () => {
  const read = (ics: string) => {
    const vtodo = new ICAL.Component(ICAL.parse(ics)).getFirstSubcomponent('vtodo')!;
    return [vtodo.getFirstPropertyValue('status'), vtodo.getFirstPropertyValue('percent-complete'),
      vtodo.getFirstPropertyValue('completed') !== null];
  };

  it('keeps STATUS, PERCENT-COMPLETE and COMPLETED consistent', () => {
    const open = mutateTodoIcs(RICH_TODO_ICS, { status: 'NEEDS-ACTION' });
    expect(read(open)).toEqual(['NEEDS-ACTION', 0, false]);
    const started = mutateTodoIcs(open, { percentComplete: 40 });
    expect(read(started)).toEqual(['IN-PROCESS', 40, false]);
    expect(read(mutateTodoIcs(started, { summary: 'Renamed' }))).toEqual(['IN-PROCESS', 40, false]);
    expect(read(mutateTodoIcs(started, { percentComplete: 0 }))).toEqual(['IN-PROCESS', 0, false]);
    const done = mutateTodoIcs(started, { percentComplete: 100 });
    expect(read(done)).toEqual(['COMPLETED', 100, true]);
    expect(read(mutateTodoIcs(done, { percentComplete: 60 }))).toEqual(['IN-PROCESS', 60, false]);
    expect(read(mutateTodoIcs(done, { percentComplete: 0 }))).toEqual(['NEEDS-ACTION', 0, false]);
    expect(read(mutateTodoIcs(done, { status: 'IN-PROCESS' }))).toEqual(['IN-PROCESS', 0, false]);
    expect(read(mutateTodoIcs(started, { status: 'COMPLETED', percentComplete: 40 }))).toEqual(['COMPLETED', 100, true]);
    const cancelled = mutateTodoIcs(started, { status: 'CANCELLED' });
    expect(read(mutateTodoIcs(cancelled, { percentComplete: 50 }))).toEqual(['CANCELLED', 50, false]);
  });

  it('sets and clears categories and priority without touching other properties', () => {
    const set = mutateTodoIcs(RICH_TODO_ICS, { categories: ['a, b', 'c\\d', 'dom'], priority: 3 });
    expect(parseCalendarObject(set, 'UTC').todo).toMatchObject({ categories: ['a, b', 'c\\d', 'dom'], priority: 3 });
    const cleared = mutateTodoIcs(set, { categories: [], priority: 0 });
    expect(cleared).not.toMatch(/^CATEGORIES/m);
    expect(cleared).toContain('X-TASKS-ORG-COLOR');
    expect(cleared).toContain('BEGIN:VALARM');
    expect(parseCalendarObject(cleared, 'UTC').todo).toMatchObject({ categories: [], priority: 0 });
  });
});
