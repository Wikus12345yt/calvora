import { describe, expect, it } from 'vitest';
import { readImportResources } from '../import.js';
import { parseCalendarObject } from '../parser.js';
import { ValidationError } from '../../services/errors.js';

function calendar(lines: string[], zones: string[] = []) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calvora//Validation tests//EN',
    ...zones, 'BEGIN:VEVENT', 'UID:validation@example.org', 'DTSTAMP:20280101T000000Z',
    ...lines, 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

function fixedZone(offset: string) {
  return [
    'BEGIN:VTIMEZONE', 'TZID:Custom/SharedOffice', 'BEGIN:STANDARD',
    'DTSTART:19700101T000000', `TZOFFSETFROM:${offset}`, `TZOFFSETTO:${offset}`,
    'END:STANDARD', 'END:VTIMEZONE',
  ];
}

const customEvent = [
  'DTSTART;TZID=Custom/SharedOffice:20280420T100000',
  'DTEND;TZID=Custom/SharedOffice:20280420T110000',
];

const start = 'DTSTART:20280420T100000Z';

describe('iCalendar import validation and timezone isolation', () => {
  it.each([
    ['date-only property containing a time', ['DTSTART;VALUE=DATE:20280420T100000Z']],
    ['date-only end containing a time', ['DTSTART;VALUE=DATE:20280420', 'DTEND;VALUE=DATE:20280421T230000Z']],
    ['date-only EXDATE containing a time', ['DTSTART;VALUE=DATE:20280420', 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE;VALUE=DATE:20280421T100000Z']],
    ['unknown timezone', ['DTSTART;TZID=Missing/Office:20280420T100000']],
    ['TZID combined with a UTC timestamp', ['DTSTART;TZID=Europe/Warsaw:20280420T100000Z']],
    ['duplicate recurrence field', [start, 'RRULE:FREQ=DAILY;FREQ=WEEKLY']],
    ['unknown recurrence field', [start, 'RRULE:FREQ=DAILY;UNKNOWN=2']],
    ['invalid weekly weekday', [start, 'RRULE:FREQ=WEEKLY;BYDAY=XX']],
    ['invalid month', [start, 'RRULE:FREQ=YEARLY;BYMONTH=13']],
    ['zero month day', [start, 'RRULE:FREQ=MONTHLY;BYMONTHDAY=0']],
    ['zero week number', [start, 'RRULE:FREQ=YEARLY;BYWEEKNO=0;BYDAY=MO']],
    ['weekly ordinal weekday', [start, 'RRULE:FREQ=WEEKLY;BYDAY=1MO']],
    ['zero ordinal weekday', [start, 'RRULE:FREQ=MONTHLY;BYDAY=0MO']],
    ['invalid week start', [start, 'RRULE:FREQ=WEEKLY;WKST=XX']],
    ['out-of-range hour', [start, 'RRULE:FREQ=DAILY;BYHOUR=24']],
    ['invalid month day list element', [start, 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1,-32']],
    ['set position without BY fields', [start, 'RRULE:FREQ=MONTHLY;BYSETPOS=1']],
    ['date without DATE declaration', ['DTSTART:20280420']],
    ['conflicting VALUE declarations', ['DTSTART;VALUE=DATE;VALUE=DATE-TIME:20280420T100000Z']],
    ['meeting with participants', [start, 'ORGANIZER:mailto:owner@example.org', 'ATTENDEE:mailto:participant@example.org']],
    ['email reminder', [start, 'BEGIN:VALARM', 'ACTION:EMAIL', 'TRIGGER:-PT5M', 'END:VALARM']],
  ] as const)('rejects %s instead of silently rewriting it', (_label, lines) => {
    expect(() => readImportResources(calendar([...lines]), 'UTC')).toThrow(ValidationError);
  });

  it('preserves explicit all-day dates and keeps quoted parameter colons intact', () => {
    const source = calendar([
      'DTSTART;VALUE=DATE:20280420', 'DTEND;VALUE=DATE:20280421',
      'ATTENDEE;CN="Team: planning":mailto:team@example.org', 'SUMMARY:All-day planning',
    ]);
    const [resource] = readImportResources(source, 'UTC');
    expect(resource!.rawIcs).toContain('DTSTART;VALUE=DATE:20280420');
    expect(resource!.rawIcs).toContain('DTEND;VALUE=DATE:20280421');
    expect(resource!.rawIcs).toContain('Team: planning');
  });

  it('accepts quoted DATE declarations and ignores VALUE text inside unrelated quoted parameters', () => {
    const source = calendar([
      'DTSTART;X-NOTE="a;b:c";VALUE="DATE":20280420',
      'DTEND;VALUE=DATE:20280421',
    ]);
    expect(readImportResources(source, 'UTC')[0]!.rawIcs).toContain('VALUE=DATE:20280420');
    const timed = calendar(['DTSTART;X-NOTE="a;VALUE=DATE;b":20280420T100000Z']);
    expect(readImportResources(timed, 'UTC')).toHaveLength(1);
  });

  it.each([
    'FREQ=MONTHLY;BYDAY=1MO,-1FR;WKST=MO',
    'FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    'FREQ=MONTHLY;BYMONTHDAY=1,-1',
    'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
  ])('accepts valid recurrence rule %s', rule => {
    const resource = readImportResources(calendar([start, `RRULE:${rule}`]), 'UTC')[0]!;
    expect(resource.rawIcs).toContain('RRULE:FREQ=');
  });

  it.each(['+2599', '-0000', '+1260', '+010060'])('rejects invalid timezone offset %s', offset => {
    expect(() => readImportResources(calendar(customEvent, fixedZone(offset)), 'UTC')).toThrow(ValidationError);
  });

  it('rejects a referenced timezone without the offsets needed for conversion', () => {
    const zone = fixedZone('+0200').filter(line => !line.startsWith('TZOFFSETTO:'));
    expect(() => readImportResources(calendar(customEvent, zone), 'UTC')).toThrow(ValidationError);
  });

  it('uses the timezone definition from each individual resource, not a previous account', () => {
    const first = calendar(customEvent, fixedZone('+0200'));
    const second = calendar(customEvent, fixedZone('-0500'));
    const readStart = (source: string) => {
      const resource = readImportResources(source, 'UTC')[0]!;
      return parseCalendarObject(resource.rawIcs, 'UTC').events[0]!.startAtUtc;
    };
    expect(readStart(first)).toBe(Date.UTC(2028, 3, 20, 8));
    expect(readStart(second)).toBe(Date.UTC(2028, 3, 20, 15));
    expect(readStart(first)).toBe(Date.UTC(2028, 3, 20, 8));
  });
});
