import { describe, expect, it } from 'vitest';
import { expandCalendarObjectEvents } from '../recurrence.js';
import { excludeOccurrenceIcs, mutateEventIcs } from '../mutator.js';

const WEEKLY_SERIES_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Calvora//Test//EN',
  'BEGIN:VEVENT',
  'UID:weekly-sync-1',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Weekly Engineering Sync',
  'DTSTART:20260601T090000Z',
  'DTEND:20260601T100000Z',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6',
  'EXDATE:20260608T090000Z',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const DST_WARSAW_SERIES_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Calvora//Test//EN',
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
  'UID:dst-warsaw-1',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Morning Coffee',
  'DTSTART;TZID=Europe/Warsaw:20260328T090000',
  'DTEND;TZID=Europe/Warsaw:20260328T093000',
  'RRULE:FREQ=DAILY;COUNT=3',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('RRULE expansion with EXDATE, RECURRENCE-ID, and timezones', () => {
  it('expands RRULE occurrences within range and omits EXDATE entries', () => {
    // 2026-06-01 is Monday. MO,WE x 6 => Jun 1, 3, 8 (excluded), 10, 15, 17.
    const occurrences = expandCalendarObjectEvents({
      objectId: 'obj-1',
      calendarId: 'cal-1',
      etag: 'etag-1',
      syncStatus: 'synced',
      rawIcs: WEEKLY_SERIES_ICS,
      rangeStartUtcMs: Date.UTC(2026, 5, 1, 0, 0, 0),
      rangeEndUtcMs: Date.UTC(2026, 5, 20, 0, 0, 0),
      targetTimezone: 'UTC',
      calendarTimezone: 'UTC',
    });

    expect(occurrences.map((o) => new Date(o.startUtcMs).toISOString())).toEqual([
      '2026-06-01T09:00:00.000Z',
      '2026-06-03T09:00:00.000Z',
      '2026-06-10T09:00:00.000Z',
      '2026-06-15T09:00:00.000Z',
      '2026-06-17T09:00:00.000Z',
    ]);
    expect(occurrences.every((o) => o.isRecurring)).toBe(true);
    expect(occurrences[0]?.rrule).toContain('FREQ=WEEKLY');
  });

  it('applies RECURRENCE-ID overrides when editing a single occurrence (scope: this)', () => {
    const mutated = mutateEventIcs(WEEKLY_SERIES_ICS, {
      scope: 'this',
      recurrenceId: '2026-06-10T09:00:00.000Z',
      summary: 'Weekly Sync (Rescheduled)',
      start: '2026-06-11T14:00:00Z',
      end: '2026-06-11T15:30:00Z',
      timezone: 'UTC',
    });

    const occurrences = expandCalendarObjectEvents({
      objectId: 'obj-1',
      calendarId: 'cal-1',
      etag: 'etag-2',
      syncStatus: 'synced',
      rawIcs: mutated,
      rangeStartUtcMs: Date.UTC(2026, 5, 1, 0, 0, 0),
      rangeEndUtcMs: Date.UTC(2026, 5, 20, 0, 0, 0),
      targetTimezone: 'UTC',
      calendarTimezone: 'UTC',
    });

    expect(occurrences).toHaveLength(5);
    const rescheduled = occurrences.find((o) => o.recurrenceId === '2026-06-10T09:00:00.000Z');
    expect(rescheduled).toBeDefined();
    expect(rescheduled?.summary).toBe('Weekly Sync (Rescheduled)');
    expect(new Date(rescheduled!.startUtcMs).toISOString()).toBe('2026-06-11T14:00:00.000Z');
    expect(new Date(rescheduled!.endUtcMs).toISOString()).toBe('2026-06-11T15:30:00.000Z');
    // Original Jun 10 09:00Z slot must no longer exist
    expect(occurrences.some((o) => o.startUtcMs === Date.UTC(2026, 5, 10, 9, 0, 0))).toBe(false);
  });

  it('removes a single occurrence via excludeOccurrenceIcs even if it previously had an override', () => {
    const withOverride = mutateEventIcs(WEEKLY_SERIES_ICS, {
      scope: 'this',
      recurrenceId: '2026-06-03T09:00:00.000Z',
      summary: 'Temporary override',
    });
    const withExcluded = excludeOccurrenceIcs(withOverride, '2026-06-03T09:00:00.000Z');

    const occurrences = expandCalendarObjectEvents({
      objectId: 'obj-1',
      calendarId: 'cal-1',
      etag: 'etag-3',
      syncStatus: 'synced',
      rawIcs: withExcluded,
      rangeStartUtcMs: Date.UTC(2026, 5, 1, 0, 0, 0),
      rangeEndUtcMs: Date.UTC(2026, 5, 20, 0, 0, 0),
      targetTimezone: 'UTC',
      calendarTimezone: 'UTC',
    });

    expect(occurrences.map((o) => new Date(o.startUtcMs).toISOString())).toEqual([
      '2026-06-01T09:00:00.000Z',
      '2026-06-10T09:00:00.000Z',
      '2026-06-15T09:00:00.000Z',
      '2026-06-17T09:00:00.000Z',
    ]);
  });

  it('maintains wall-clock hour across Europe/Warsaw spring DST transition (CET -> CEST)', () => {
    // DST in Europe/Warsaw starts Sunday 2026-03-29 at 02:00 CET -> 03:00 CEST
    const occurrences = expandCalendarObjectEvents({
      objectId: 'obj-dst',
      calendarId: 'cal-1',
      etag: 'etag-dst',
      syncStatus: 'synced',
      rawIcs: DST_WARSAW_SERIES_ICS,
      rangeStartUtcMs: Date.UTC(2026, 2, 27, 0, 0, 0),
      rangeEndUtcMs: Date.UTC(2026, 3, 1, 0, 0, 0),
      targetTimezone: 'Europe/Warsaw',
      calendarTimezone: 'Europe/Warsaw',
    });

    expect(occurrences).toHaveLength(3);
    // Mar 28 09:00 CET (+01:00) => 08:00Z
    expect(new Date(occurrences[0]!.startUtcMs).toISOString()).toBe('2026-03-28T08:00:00.000Z');
    // Mar 29 09:00 CEST (+02:00) => 07:00Z
    expect(new Date(occurrences[1]!.startUtcMs).toISOString()).toBe('2026-03-29T07:00:00.000Z');
    // Mar 30 09:00 CEST (+02:00) => 07:00Z
    expect(new Date(occurrences[2]!.startUtcMs).toISOString()).toBe('2026-03-30T07:00:00.000Z');

    // Formatted in Europe/Warsaw, all three start at 09:00 local wall time
    expect(occurrences[0]!.start).toContain('2026-03-28T09:00:00');
    expect(occurrences[1]!.start).toContain('2026-03-29T09:00:00');
    expect(occurrences[2]!.start).toContain('2026-03-30T09:00:00');
  });
});

it('keeps DURATION without adding a conflicting DTEND on a renamed occurrence', () => {
  const series = WEEKLY_SERIES_ICS.replace('DTEND:20260601T100000Z', 'DURATION:PT45M');
  const rawIcs = mutateEventIcs(series, {
    scope: 'this', recurrenceId: '2026-06-10T09:00:00Z', summary: 'Renamed',
  });
  expect(rawIcs).not.toContain('DTEND');
  expect(rawIcs.match(/DURATION:PT45M/g)).toHaveLength(2);
  const occurrences = expandCalendarObjectEvents({
    objectId: 'obj', calendarId: 'cal', etag: 'etag', syncStatus: 'synced', rawIcs,
    rangeStartUtcMs: Date.UTC(2026, 5, 1), rangeEndUtcMs: Date.UTC(2026, 5, 20), targetTimezone: 'UTC',
  });
  expect(occurrences.find(o => o.summary === 'Renamed')).toMatchObject({
    startUtcMs: Date.UTC(2026, 5, 10, 9), endUtcMs: Date.UTC(2026, 5, 10, 9, 45),
  });
});

describe('moving an entire series', () => {
  const expand = (rawIcs: string) => expandCalendarObjectEvents({
    objectId: 'obj-1', calendarId: 'cal-1', etag: null, syncStatus: 'synced', rawIcs,
    rangeStartUtcMs: Date.UTC(2026, 0, 1), rangeEndUtcMs: Date.UTC(2027, 0, 1),
    targetTimezone: 'UTC', calendarTimezone: 'UTC',
  }).map(o => [new Date(o.startUtcMs).toISOString(), o.summary]);

  it('keeps deleted occurrences deleted and does not duplicate a rescheduled one', () => {
    const source = mutateEventIcs(WEEKLY_SERIES_ICS, {
      scope: 'this', recurrenceId: '2026-06-10T09:00:00.000Z', summary: 'Moved',
      start: '2026-06-11T14:00:00Z', end: '2026-06-11T15:00:00Z', timezone: 'UTC',
    });
    const title = 'Weekly Engineering Sync';
    expect(expand(mutateEventIcs(source, {
      scope: 'all', start: '2026-06-01T10:00:00Z', end: '2026-06-01T11:00:00Z', timezone: 'UTC',
    }))).toEqual([
      ['2026-06-01T10:00:00.000Z', title],
      ['2026-06-03T10:00:00.000Z', title],
      ['2026-06-11T14:00:00.000Z', 'Moved'],
      ['2026-06-15T10:00:00.000Z', title],
      ['2026-06-17T10:00:00.000Z', title],
    ]);
  });

  it('round-trips timed and all-day series with extra dates, alarms and custom fields', () => {
    const source = WEEKLY_SERIES_ICS.replace('END:VEVENT', [
      'RDATE:20260620T090000Z,20260621T090000Z', 'X-CLIENT:private',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Keep', 'TRIGGER:-PT15M', 'END:VALARM', 'END:VEVENT',
    ].join('\r\n'));
    const days = mutateEventIcs(source, {
      scope: 'all', start: '2026-06-01T00:00:00Z', end: '2026-06-02T00:00:00Z',
      isAllDay: true, timezone: 'UTC',
    });
    expect(days).toContain('EXDATE;VALUE=DATE:20260608');
    expect(days).toContain('RDATE;VALUE=DATE:20260620');
    const timed = mutateEventIcs(days, {
      scope: 'all', start: '2026-06-01T09:00:00Z', end: '2026-06-01T10:00:00Z',
      isAllDay: false, timezone: 'UTC',
    });
    expect(expand(timed)).toEqual(expand(source));
    expect(timed).toContain('RDATE:20260621T090000Z');
    expect(timed).toContain('X-CLIENT:private');
    expect(timed).toContain('TRIGGER:-PT15M');
  });

  it('moves renamed and deleted occurrences by local time across a clock change', () => {
    const renamed = mutateEventIcs(DST_WARSAW_SERIES_ICS, {
      scope: 'this', recurrenceId: '2026-03-29T07:00:00.000Z', summary: 'Renamed',
    });
    const source = excludeOccurrenceIcs(renamed, '2026-03-30T07:00:00.000Z');
    expect(expand(mutateEventIcs(source, {
      scope: 'all', start: '2026-03-28T09:00:00Z', end: '2026-03-28T09:30:00Z', timezone: 'Europe/Warsaw',
    }))).toEqual([
      ['2026-03-28T09:00:00.000Z', 'Morning Coffee'],
      ['2026-03-29T08:00:00.000Z', 'Renamed'],
    ]);
  });
});
