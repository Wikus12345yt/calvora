import { expect, it } from 'vitest';
import { createEventIcs } from '../mutator.js';
import { expandCalendarObjectEvents } from '../recurrence.js';

const expand = (timezone: string, start: string, rrule: string, isAllDay = false) => {
  const startMs = Date.parse(start);
  return expandCalendarObjectEvents({
    objectId: 'o', calendarId: 'c', etag: null, syncStatus: 'synced', targetTimezone: timezone,
    rangeStartUtcMs: -Infinity, rangeEndUtcMs: Date.parse('2028-01-01T00:00:00Z'),
    rawIcs: createEventIcs({
      uid: 'u', summary: 's', start, end: new Date(startMs + (isAllDay ? 86_400_000 : 1_800_000)).toISOString(),
      isAllDay, timezone, rrule,
    }),
  });
};

it.each([
  // 23:30 on 5 July in Warsaw; the last day is 7 July there.
  ['Europe/Warsaw', '2027-07-05T21:30:00Z', '20270707T215959Z', 3],
  // 01:00 on 5 July in New York; 8 July 01:00 is before this UNTIL only if it is misread as local time.
  ['America/New_York', '2027-07-05T05:00:00Z', '20270708T035959Z', 3],
  ['UTC', '2027-07-05T23:30:00Z', '20270707T235959Z', 3],
  // A single day is a valid, if short, series.
  ['Europe/Warsaw', '2027-07-05T21:30:00Z', '20270705T215959Z', 1],
])('includes exactly the last local day in %s', (timezone, start, until, count) => {
  const found = expand(timezone, start, `FREQ=DAILY;UNTIL=${until}`);
  expect(found).toHaveLength(count);
  expect(found[0]!.rrule).toBe(`FREQ=DAILY;UNTIL=${until}`);
});

it('includes the last all-day date', () => {
  const found = expand('America/New_York', '2027-07-05T00:00:00Z', 'FREQ=DAILY;UNTIL=20270707', true);
  expect(found.map(event => event.start)).toEqual(['2027-07-05', '2027-07-06', '2027-07-07']);
  expect(found[2]!.series).toMatchObject({ startUtcMs: Date.UTC(2027, 6, 5), isAllDay: true });
});

it('shows only the first date of a stored rule that never occurs', () => {
  const rawIcs = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:u', 'DTSTART:20270105T090000Z',
    'DTEND:20270105T100000Z', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const found = expandCalendarObjectEvents({
    objectId: 'o', calendarId: 'c', etag: null, syncStatus: 'synced', rawIcs, targetTimezone: 'UTC',
    rangeStartUtcMs: -Infinity, rangeEndUtcMs: Infinity,
  });
  expect(found.map(event => event.start)).toEqual(['2027-01-05T09:00:00.000Z']);
});
