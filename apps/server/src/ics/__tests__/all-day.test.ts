import { describe, expect, it } from 'vitest';
import { createEventIcs, excludeOccurrenceIcs, mutateEventIcs } from '../mutator.js';

const create = (rrule?: string) => createEventIcs({
  uid: 'all-day', summary: 'Holiday', start: '2026-06-10T00:00:00.000Z', end: '2026-06-11T00:00:00.000Z',
  isAllDay: true, timezone: 'Europe/Warsaw', rrule,
});
const dates = (ics: string) => ics.match(/^(DTSTART|DTEND|EXDATE|RECURRENCE-ID).*$/gm)?.map((line) => line.trim());

describe('all-day iCalendar dates', () => {
  it('writes the chosen dates with a single VALUE parameter', () => {
    const ics = create();
    expect(dates(ics)).toEqual(['DTSTART;VALUE=DATE:20260610', 'DTEND;VALUE=DATE:20260611']);
    expect(dates(mutateEventIcs(ics, {
      start: '2026-06-12T00:00:00.000Z', end: '2026-06-13T00:00:00.000Z', timezone: 'Europe/Warsaw',
    }))).toEqual(['DTSTART;VALUE=DATE:20260612', 'DTEND;VALUE=DATE:20260613']);
  });

  it('repairs the duplicate parameter written by earlier versions', () => {
    const old = create().replaceAll('VALUE=DATE:', 'VALUE=DATE;VALUE=DATE:');
    expect(dates(mutateEventIcs(old, {
      start: '2026-06-12T00:00:00.000Z', end: '2026-06-13T00:00:00.000Z',
    }))).toEqual(['DTSTART;VALUE=DATE:20260612', 'DTEND;VALUE=DATE:20260613']);
  });

  it('uses plain dates for changed and deleted occurrences', () => {
    const series = create('FREQ=DAILY;COUNT=5');
    expect(dates(excludeOccurrenceIcs(series, '2026-06-11'))).toContain('EXDATE;VALUE=DATE:20260611');
    const moved = dates(mutateEventIcs(series, {
      scope: 'this', recurrenceId: '2026-06-11', start: '2026-06-20T00:00:00.000Z', end: '2026-06-21T00:00:00.000Z',
    }));
    expect(moved).toEqual(expect.arrayContaining([
      'DTSTART;VALUE=DATE:20260610', 'RECURRENCE-ID;VALUE=DATE:20260611', 'DTSTART;VALUE=DATE:20260620', 'DTEND;VALUE=DATE:20260621',
    ]));
  });
});
