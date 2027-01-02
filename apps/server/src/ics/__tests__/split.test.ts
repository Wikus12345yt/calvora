import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { expandCalendarObjectEvents } from '../recurrence.js';
import { SeriesCut } from '../split.js';
import { mutateEventIcs, type MutateEventIcsPatch } from '../mutator.js';

const WARSAW = ['BEGIN:VTIMEZONE', 'TZID:Europe/Warsaw',
  'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'END:DAYLIGHT', 'END:VTIMEZONE'];

const event = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:s1', 'DTSTAMP:20270101T000000Z', ...lines, 'END:VEVENT'];
const calendar = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Other//EN', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const series = (...lines: string[]) => calendar(...event('SUMMARY:Series', ...lines));
const utc = (...lines: string[]) => series('DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', ...lines);

const expand = (rawIcs: string, calendarTimezone = 'UTC') => expandCalendarObjectEvents({
  objectId: 'o', calendarId: 'c', etag: null, syncStatus: 'synced', rawIcs,
  rangeStartUtcMs: -Infinity, rangeEndUtcMs: Date.UTC(2029, 0, 1), targetTimezone: 'UTC', calendarTimezone, limit: 40,
});
const starts = (rawIcs: string, tz?: string) =>
  expand(rawIcs, tz).map((o) => new Date(o.startUtcMs).toISOString().slice(0, 16));
const cut = (rawIcs: string, recurrenceId: string, patch: MutateEventIcsPatch = {}, tz = 'UTC') => {
  const at = new SeriesCut(rawIcs, recurrenceId, tz);
  return { head: at.end(), tail: at.continue('new', patch) };
};
const code = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    return (err as { code?: string }).code;
  }
  return 'none';
};
const rrule = (rawIcs: string) => /^RRULE:(.*?)\r?$/m.exec(rawIcs.slice(rawIcs.indexOf('BEGIN:VEVENT')))?.[1];

/** Both halves together show exactly what the series showed. */
function expectSameDates(rawIcs: string, recurrenceId: string, tz?: string) {
  const { head, tail } = cut(rawIcs, recurrenceId, {}, tz);
  const all = starts(rawIcs, tz);
  expect([...starts(head, tz), ...starts(tail, tz)].slice(0, 30)).toEqual(all.slice(0, 30));
  return { head, tail };
}

describe('splitting a series', () => {
  it('divides COUNT, including deleted occurrences', () => {
    const ics = utc('RRULE:FREQ=WEEKLY;COUNT=6', 'EXDATE:20270111T090000Z,20270201T090000Z');
    const { head, tail } = expectSameDates(ics, '2027-01-25T09:00:00.000Z');
    expect(rrule(head)).toBe('FREQ=WEEKLY;COUNT=3');
    expect(rrule(tail)).toBe('FREQ=WEEKLY;COUNT=3');
    expect(head).toContain('EXDATE:20270111T090000Z');
    expect(head).not.toContain('20270201');
    expect(tail).toContain('EXDATE:20270201T090000Z');
    expect(tail).not.toContain('20270111');
    expect(tail).toContain('UID:new');
    expect(tail).not.toContain('UID:s1');
    expect(head).toContain('UID:s1');
  });

  it('ends an endless series in UTC and keeps the tail endless', () => {
    const { head, tail } = expectSameDates(utc('RRULE:FREQ=DAILY'), '2027-01-07T09:00:00.000Z');
    expect(rrule(head)).toBe('FREQ=DAILY;UNTIL=20270106T090000Z');
    expect(rrule(tail)).toBe('FREQ=DAILY');
  });

  it('uses a date for an all-day series, with the last day included', () => {
    const { head, tail } = expectSameDates(series('DTSTART;VALUE=DATE:20270104', 'DTEND;VALUE=DATE:20270106',
      'RRULE:FREQ=WEEKLY;UNTIL=20270125', 'EXDATE;VALUE=DATE:20270111'), '2027-01-18');
    expect(rrule(head)).toBe('FREQ=WEEKLY;UNTIL=20270111');
    expect(rrule(tail)).toBe('FREQ=WEEKLY;UNTIL=20270125');
    expect(tail).toContain('DTSTART;VALUE=DATE:20270118');
    expect(tail).toContain('DTEND;VALUE=DATE:20270120');
    expect(tail).not.toContain('EXDATE');
  });

  it('uses a local time for a floating series', () => {
    const { head, tail } = expectSameDates(series('DTSTART:20270104T090000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY'),
      '2027-01-06T14:00:00.000Z', 'America/New_York');
    expect(rrule(head)).toBe('FREQ=DAILY;UNTIL=20270105T090000');
    expect(tail).toMatch(/^DTSTART:20270106T090000\r$/m);
    expect(tail).toContain('DURATION:PT1H');
  });

  it.each([true, false])('keeps local time across clock changes (VTIMEZONE: %s)', (embedded) => {
    for (const [first, selected] of [['20270326T090000', '2027-03-28T07:00:00.000Z'], ['20271029T090000', '2027-10-31T08:00:00.000Z']]) {
      const ics = calendar(...(embedded ? WARSAW : []), ...event('SUMMARY:A', `DTSTART;TZID=Europe/Warsaw:${first}`,
        `DTEND;TZID=Europe/Warsaw:${first!.replace('T09', 'T10')}`, 'RRULE:FREQ=DAILY;COUNT=6'));
      const { tail, head } = expectSameDates(ics, selected!);
      expect(tail).toMatch(/DTSTART;TZID=Europe\/Warsaw:2027\d{4}T090000/);
      expect(tail).toMatch(/DTEND;TZID=Europe\/Warsaw:2027\d{4}T100000/);
      expect(head.includes('BEGIN:VTIMEZONE') && tail.includes('BEGIN:VTIMEZONE')).toBe(embedded);
    }
  });

  it('splits at a local time that the clock change skips', () => {
    const ics = series('DTSTART;TZID=Europe/Warsaw:20270326T023000', 'DURATION:PT30M', 'RRULE:FREQ=DAILY');
    const gap = starts(ics)[2]!;
    const { tail } = expectSameDates(ics, `${gap}:00.000Z`);
    expect(tail).toContain('DTSTART;TZID=Europe/Warsaw:20270328T023000');
  });

  it('keeps a timezone known only from its VTIMEZONE', () => {
    const zone = WARSAW.map((line) => line.replace('Europe/Warsaw', 'Office time'));
    const ics = calendar(...zone, ...event('SUMMARY:A', 'DTSTART;TZID=Office time:20270326T090000',
      'DTEND;TZID=Office time:20270326T100000', 'RRULE:FREQ=DAILY;UNTIL=20270401T070000Z'));
    const { tail } = expectSameDates(ics, '2027-03-29T07:00:00.000Z');
    expect(tail).toContain('DTSTART;TZID=Office time:20270329T090000');
    expect(tail).toContain('DTEND;TZID=Office time:20270329T100000');
    expect(tail).toContain('TZID:Office time');
  });

  it.each([
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', '2027-01-22'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU', '2027-01-17'],
    ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,-1', null],
    ['FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=4,-1', null],
    ['FREQ=MONTHLY;BYDAY=1MO', null],
    ['FREQ=DAILY;INTERVAL=3', null],
    ['FREQ=DAILY;BYHOUR=9,15', null],
    ['FREQ=YEARLY;BYMONTH=1,7;BYDAY=1MO', null],
  ])('keeps every date of %s', (rule, date) => {
    const ics = utc(`RRULE:${rule}`);
    for (const selected of date ? [`${date}T09:00`] : starts(ics).slice(1, 4)) {
      expectSameDates(ics, `${selected}:00.000Z`);
    }
  });

  it('distributes RDATE and overrides by the occurrence they replace, not by their new time', () => {
    const ics = calendar(
      ...event('SUMMARY:Series', 'DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=5',
        'RDATE:20270106T120000Z,20270127T120000Z'),
      ...event('SUMMARY:Early, moved late', 'RECURRENCE-ID:20270111T090000Z', 'DTSTART:20270220T090000Z', 'DTEND:20270220T100000Z'),
      ...event('SUMMARY:Late, moved early', 'RECURRENCE-ID:20270125T090000Z', 'DTSTART:20270105T090000Z', 'DTEND:20270105T100000Z'),
    );
    const { head, tail } = cut(ics, '2027-01-18T09:00:00.000Z');
    expect(starts(head)).toEqual(['2027-01-04T09:00', '2027-01-06T12:00', '2027-02-20T09:00']);
    expect(starts(tail)).toEqual(['2027-01-05T09:00', '2027-01-18T09:00', '2027-01-27T12:00', '2027-02-01T09:00']);
    expect(head).not.toContain('Late');
    expect(tail).not.toContain('Early');
    expect(tail.match(/UID:new/g)).toHaveLength(2);
  });

  it('splits a series that consists of RDATE only', () => {
    const ics = utc('RDATE:20270106T090000Z,20270110T090000Z');
    expect(starts(ics)).toEqual(['2027-01-04T09:00', '2027-01-06T09:00', '2027-01-10T09:00']);
    expectSameDates(ics, '2027-01-06T09:00:00.000Z');
    const { head, tail } = expectSameDates(ics, '2027-01-10T09:00:00.000Z');
    expect(head).not.toContain('20270110');
    expect(tail).toContain('DTSTART:20270110T090000Z');
  });

  it('keeps alarms, unknown properties and components in both halves', () => {
    const ics = calendar('X-WR-CALNAME:Work', ...event('SUMMARY:A', 'DTSTART:20270104T090000Z', 'RRULE:FREQ=DAILY;COUNT=4',
      'X-CUSTOM;X-P=1:kept', 'CATEGORIES:One,Two', 'BEGIN:VALARM', 'ACTION:AUDIO', 'TRIGGER:-PT7M', 'X-TONE:bell', 'END:VALARM'));
    const { head, tail } = cut(ics, '2027-01-06T09:00:00.000Z', { summary: 'B' });
    for (const half of [head, tail]) {
      for (const text of ['X-WR-CALNAME:Work', 'X-CUSTOM;X-P=1:kept', 'CATEGORIES:One,Two', 'ACTION:AUDIO', 'X-TONE:bell']) {
        expect(half).toContain(text);
      }
    }
    expect(head).toContain('SUMMARY:A');
    expect(tail).toContain('SUMMARY:B');
  });
});

describe('changing the tail', () => {
  const base = (...lines: string[]) => [
    ...event('SUMMARY:Series', 'DTSTART;TZID=Europe/Warsaw:20270322T090000', 'DTEND;TZID=Europe/Warsaw:20270322T100000', ...lines),
  ];
  const later = { start: '2027-03-24T10:30:00Z', end: '2027-03-24T12:00:00Z', timezone: 'Europe/Warsaw' };

  it('moves exceptions and UNTIL with the new time across a clock change', () => {
    const ics = calendar(...base('RRULE:FREQ=DAILY;UNTIL=20270331T070000Z', 'EXDATE;TZID=Europe/Warsaw:20270323T090000,20270329T090000',
      'RDATE;TZID=Europe/Warsaw:20270403T090000'),
    ...event('SUMMARY:Renamed', 'RECURRENCE-ID;TZID=Europe/Warsaw:20270330T090000',
      'DTSTART;TZID=Europe/Warsaw:20270330T090000', 'DTEND;TZID=Europe/Warsaw:20270330T100000'),
    ...event('SUMMARY:Moved', 'RECURRENCE-ID;TZID=Europe/Warsaw:20270326T090000',
      'DTSTART;TZID=Europe/Warsaw:20270326T180000', 'DTEND;TZID=Europe/Warsaw:20270326T190000'));
    const { head, tail } = cut(ics, '2027-03-24T08:00:00.000Z', later);
    expect(starts(head)).toEqual(['2027-03-22T08:00']);
    expect(rrule(tail)).toBe('FREQ=DAILY;UNTIL=20270331T093000Z');
    expect(expand(tail).map((o) => [new Date(o.startUtcMs).toISOString().slice(5, 16), o.summary])).toEqual([
      ['03-24T10:30', 'Series'], ['03-25T10:30', 'Series'], ['03-26T17:00', 'Moved'], ['03-27T10:30', 'Series'],
      ['03-28T09:30', 'Series'], ['03-30T09:30', 'Renamed'], ['03-31T09:30', 'Series'], ['04-03T09:30', 'Series'],
    ]);
  });

  it('changes UNTIL and exceptions between timed and all-day', () => {
    const timed = calendar(...base('RRULE:FREQ=DAILY;UNTIL=20270326T080000Z', 'EXDATE;TZID=Europe/Warsaw:20270325T090000'));
    const { tail } = cut(timed, '2027-03-24T08:00:00.000Z', { start: '2027-03-24T00:00:00Z', end: '2027-03-25T00:00:00Z', isAllDay: true });
    expect(rrule(tail)).toBe('FREQ=DAILY;UNTIL=20270326');
    expect(starts(tail)).toEqual(['2027-03-24T00:00', '2027-03-26T00:00']);

    const days = series('DTSTART;VALUE=DATE:20270322', 'RRULE:FREQ=DAILY;UNTIL=20270329');
    const result = cut(days, '2027-03-27', { start: '2027-03-27T20:00:00Z', end: '2027-03-27T21:00:00Z', isAllDay: false, timezone: 'Europe/Warsaw' });
    expect(rrule(result.tail)).toBe('FREQ=DAILY;UNTIL=20270329T190000Z');
    expect(starts(result.tail)).toEqual(['2027-03-27T20:00', '2027-03-28T19:00', '2027-03-29T19:00']);
  });

  it('keeps a date-only EXDATE effective after the time changes', () => {
    const ics = calendar(...base('RRULE:FREQ=DAILY;COUNT=5', 'EXDATE;VALUE=DATE:20270325'));
    const { tail } = cut(ics, '2027-03-24T08:00:00.000Z', later);
    expect(starts(tail)).toEqual(['2027-03-24T10:30', '2027-03-26T10:30']);
  });

  it('shows the change on a selected occurrence that had its own version', () => {
    const ics = calendar(...base('RRULE:FREQ=DAILY;COUNT=5'),
      ...event('SUMMARY:Special', 'RECURRENCE-ID;TZID=Europe/Warsaw:20270324T090000', 'LOCATION:Here',
        'DTSTART;TZID=Europe/Warsaw:20270324T150000', 'DTEND;TZID=Europe/Warsaw:20270324T160000'));
    const renamed = expand(cut(ics, '2027-03-24T08:00:00.000Z', { summary: 'New' }).tail);
    expect(renamed.map((o) => o.summary)).toEqual(['New', 'New', 'New']);
    expect(renamed[0]).toMatchObject({ location: 'Here', startUtcMs: Date.UTC(2027, 2, 24, 14) });
    const moved = expand(cut(ics, '2027-03-24T08:00:00.000Z', later).tail);
    expect(moved.map((o) => [o.summary, o.startUtcMs, o.endUtcMs - o.startUtcMs])).toEqual([24, 25, 26].map((day) =>
      [day === 24 ? 'Special' : 'Series', Date.UTC(2027, 2, day, 10, 30), 5_400_000]));
  });

  it('uses a new rule as given, or leaves one plain event', () => {
    const ics = calendar(...base('RRULE:FREQ=DAILY;COUNT=9', 'EXDATE;TZID=Europe/Warsaw:20270326T090000', 'RDATE;TZID=Europe/Warsaw:20270501T090000'));
    expect(rrule(cut(ics, '2027-03-24T08:00:00.000Z', { rrule: 'FREQ=WEEKLY;COUNT=2' }).tail)).toBe('FREQ=WEEKLY;COUNT=2');
    const { tail } = cut(ics, '2027-03-24T08:00:00.000Z', { rrule: null, summary: 'Once' });
    expect(tail).not.toMatch(/RRULE|RDATE|EXDATE/);
    expect(expand(tail)).toMatchObject([{ summary: 'Once', isRecurring: false }]);
  });

  it('refuses a new day that the rule does not include', () => {
    const ics = calendar(...base('RRULE:FREQ=WEEKLY;BYDAY=MO'));
    const tuesday = { start: '2027-03-30T07:00:00Z', end: '2027-03-30T08:00:00Z', timezone: 'Europe/Warsaw' };
    const at = new SeriesCut(ics, '2027-03-29T07:00:00.000Z', 'UTC');
    expect(code(() => at.continue('new', tuesday))).toBe('SPLIT_RULE_MISMATCH');
    expect(code(() => at.continue('new', { ...tuesday, rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3' }))).toBe('SPLIT_RULE_MISMATCH');
    expect(starts(at.continue('new', { ...tuesday, rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=2' }))).toEqual(['2027-03-30T07:00', '2027-04-06T07:00']);
  });
});

describe('selecting an occurrence', () => {
  it('treats the first one as the entire series, whatever its rule', () => {
    const at = new SeriesCut(utc('RRULE:FREQ=DAILY;COUNT=3', 'EXRULE:FREQ=WEEKLY'), '2027-01-04T09:00:00.000Z', 'UTC');
    expect(at).toMatchObject({ isFirst: true, isWhole: true });
  });

  it('replaces the whole series when all earlier occurrences were deleted', () => {
    const ics = utc('RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20270104T090000Z', 'EXDATE;VALUE=DATE:20270105');
    const at = new SeriesCut(ics, '2027-01-06T09:00:00.000Z', 'UTC');
    expect(at).toMatchObject({ isFirst: false, isWhole: true });
    const tail = at.continue('s1', { start: '2027-01-06T11:00:00Z', end: '2027-01-06T12:00:00Z' });
    expect(tail).toContain('UID:s1');
    expect(starts(tail)).toEqual(['2027-01-06T11:00', '2027-01-07T11:00', '2027-01-08T11:00']);
  });

  it.each([
    ['an excluded date', utc('RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20270106T090000Z')],
    ['a date after the end', utc('RRULE:FREQ=DAILY;COUNT=2')],
    ['another time', utc('RRULE:FREQ=DAILY;BYHOUR=8')],
  ])('refuses %s', (_name, ics) => {
    expect(code(() => cut(ics, '2027-01-06T09:00:00.000Z'))).toBe('SPLIT_NOT_FOUND');
  });

  it.each([
    ['two rules', utc('RRULE:FREQ=DAILY', 'RRULE:FREQ=WEEKLY')],
    ['EXRULE', utc('RRULE:FREQ=DAILY', 'EXRULE:FREQ=WEEKLY')],
    ['an unknown rule part', utc('RRULE:FREQ=DAILY;SKIP=OMIT')],
    ['COUNT with UNTIL', utc('RRULE:FREQ=DAILY;COUNT=9;UNTIL=20270201T000000Z')],
    ['an hourly rule', utc('RRULE:FREQ=HOURLY')],
    ['RDATE periods', utc('RRULE:FREQ=DAILY', 'RDATE;VALUE=PERIOD:20270107T090000Z/PT1H')],
    ['COUNT with a first event outside the rule', utc('RRULE:FREQ=DAILY;BYDAY=TU,WE,TH;COUNT=9')],
    ['COUNT with a first event on another weekday', utc('RRULE:FREQ=WEEKLY;BYDAY=TU,WE;COUNT=9')],
    ['THISANDFUTURE', calendar(...event('DTSTART:20270104T090000Z', 'RRULE:FREQ=DAILY'),
      ...event('RECURRENCE-ID;RANGE=THISANDFUTURE:20270105T090000Z', 'DTSTART:20270105T110000Z'))],
  ])('refuses %s', (_name, ics) => {
    expect(code(() => cut(ics, '2027-01-06T09:00:00.000Z'))).toBe('SPLIT_UNSUPPORTED');
  });

  it('can end, but not continue, a series at an added date', () => {
    const at = new SeriesCut(utc('RRULE:FREQ=WEEKLY;COUNT=4', 'RDATE:20270113T090000Z'), '2027-01-13T09:00:00.000Z', 'UTC');
    expect(starts(at.end())).toEqual(['2027-01-04T09:00', '2027-01-11T09:00']);
    expect(code(() => at.continue('new', {}))).toBe('SPLIT_UNSUPPORTED');
  });

  it('reports how many dates of COUNT remain', () => {
    const ics = utc('RRULE:FREQ=WEEKLY;COUNT=4', 'RDATE:20270113T090000Z', 'EXDATE:20270118T090000Z');
    expect(expand(ics).map((o) => o.series?.remainingCount)).toEqual([4, 3, undefined, 1]);
    expect(expand(utc('RRULE:FREQ=DAILY'))[0]!.series).not.toHaveProperty('remainingCount');
  });

  it('leaves the input untouched', () => {
    const ics = utc('RRULE:FREQ=DAILY;COUNT=3');
    const same = mutateEventIcs(ics, { nowMs: 0 });
    cut(ics, '2027-01-05T09:00:00.000Z', { summary: 'x' });
    expect(mutateEventIcs(ics, { nowMs: 0 })).toBe(same);
    expect(() => ICAL.parse(ics)).not.toThrow();
  });
});
