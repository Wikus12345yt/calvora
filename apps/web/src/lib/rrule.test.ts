import { describe, expect, it } from 'vitest';
import {
  buildRruleFromFormState, changedRrule, monthlyPosition, NO_RECURRENCE, parseRruleToFormState,
  changeRuleCount, recurrenceError, remainingRule, ruleStartDateKey, type RuleContext,
} from './rrule';

const warsaw: RuleContext = { isAllDay: false, timezone: 'Europe/Warsaw', startUtcMs: Date.UTC(2027, 0, 5, 9) };
const allDay: RuleContext = { isAllDay: true, timezone: null, startUtcMs: Date.UTC(2027, 0, 5) };
const roundTrip = (rule: string, context = warsaw) =>
  buildRruleFromFormState(parseRruleToFormState(rule, context), context);

it('keeps weekday and count constraints when reopening the event form', () => {
  const rule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=7';
  const form = parseRruleToFormState(`RRULE:${rule}`);
  expect(form.preset).toBe('WEEKDAYS');
  expect(buildRruleFromFormState(form)).toBe(rule);
});

it.each([
  ['FREQ=DAILY;INTERVAL=3', { preset: 'DAILY', interval: '3' }],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,FR;WKST=SU', { preset: 'WEEKLY', weekdays: ['TU', 'FR'] }],
  ['FREQ=MONTHLY', { preset: 'MONTHLY', monthly: 'date', monthDay: '' }],
  ['FREQ=MONTHLY;BYMONTHDAY=-1', { monthly: 'date', monthDay: '-1' }],
  ['FREQ=MONTHLY;BYDAY=-1FR', { monthly: 'position', position: '-1', positionDay: 'FR' }],
  ['FREQ=MONTHLY;BYDAY=2TU;COUNT=4', { position: '2', positionDay: 'TU', end: 'count', count: '4' }],
  ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1', { position: '1', positionDay: 'WORKDAY' }],
  ['FREQ=YEARLY;UNTIL=20300105T225959Z', { preset: 'YEARLY', end: 'until', until: '2030-01-05' }],
])('represents %s in the form', (rule, expected) => {
  expect(parseRruleToFormState(rule, warsaw)).toMatchObject(expected);
  expect(roundTrip(rule)).toBe(rule);
});

it.each([
  'FREQ=MONTHLY;BYDAY=1MO,3MO', 'FREQ=MONTHLY;BYDAY=5FR', 'FREQ=MONTHLY;BYDAY=FR', 'FREQ=MONTHLY;BYMONTHDAY=1,15',
  'FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1', 'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13', 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'FREQ=DAILY;BYDAY=MO', 'FREQ=WEEKLY;BYDAY=1MO', 'FREQ=HOURLY', 'FREQ=DAILY;COUNT=5000', 'freq=weekly;x-foo=Bar',
  'FREQ=DAILY;COUNT=2;UNTIL=20270110T000000Z', 'FREQ=DAILY;UNTIL=20270110', 'FREQ=DAILY;UNTIL=20270110T120000',
  'FREQ=DAILY;COUNT=2;COUNT=3', 'FREQ=MONTHLY;BYSETPOS=1',
])('preserves %s as custom text', rule => {
  expect(parseRruleToFormState(rule, warsaw)).toMatchObject({ preset: 'CUSTOM', customRrule: rule });
  expect(roundTrip(rule)).toBe(rule);
  expect(changedRrule(parseRruleToFormState(rule, warsaw), rule, warsaw, warsaw)).toBeUndefined();
});

describe('last date', () => {
  const until = (context: RuleContext) =>
    buildRruleFromFormState({ ...NO_RECURRENCE, preset: 'DAILY', end: 'until', until: '2027-07-10' }, context);

  it('matches the event type and includes the whole day in the event timezone', () => {
    expect(until(allDay)).toBe('FREQ=DAILY;UNTIL=20270710');
    expect(until(warsaw)).toBe('FREQ=DAILY;UNTIL=20270710T215959Z');
    expect(until({ ...warsaw, timezone: 'America/New_York' })).toBe('FREQ=DAILY;UNTIL=20270711T035959Z');
    expect(until({ ...warsaw, timezone: null })).toBe('FREQ=DAILY;UNTIL=20270710T235959');
  });

  it('shows the last day that really has an occurrence', () => {
    // The event starts at 10:00 in Warsaw.
    expect(parseRruleToFormState('FREQ=DAILY;UNTIL=20270110T090000Z', warsaw).until).toBe('2027-01-10');
    expect(parseRruleToFormState('FREQ=DAILY;UNTIL=20270110T085959Z', warsaw).until).toBe('2027-01-09');
    expect(parseRruleToFormState('FREQ=DAILY;UNTIL=20270110T000000Z', allDay).until).toBe('2027-01-10');
  });
});

describe('changedRrule', () => {
  const rule = 'INTERVAL=1;FREQ=DAILY;UNTIL=20270110T090000Z';
  const form = parseRruleToFormState(rule, warsaw);

  it('sends nothing for an untouched rule, even one written differently', () => {
    expect(changedRrule(form, rule, warsaw, warsaw)).toBeUndefined();
    const weekly = 'FREQ=WEEKLY;BYDAY=FR,MO;INTERVAL=1';
    expect(changedRrule(parseRruleToFormState(weekly, warsaw), weekly, warsaw,
      { ...warsaw, startUtcMs: warsaw.startUtcMs + 3_600_000 })).toBeUndefined();
  });

  it('keeps the last day when the event moves or becomes all-day', () => {
    expect(changedRrule(form, rule, warsaw, { ...warsaw, startUtcMs: warsaw.startUtcMs + 3_600_000 }))
      .toBe('FREQ=DAILY;UNTIL=20270110T225959Z');
    expect(changedRrule(form, rule, warsaw, allDay)).toBe('FREQ=DAILY;UNTIL=20270110');
  });

  it('sends edits and removal', () => {
    expect(changedRrule({ ...form, interval: '2', end: 'never' }, rule, warsaw, warsaw)).toBe('FREQ=DAILY;INTERVAL=2');
    expect(changedRrule(NO_RECURRENCE, rule, warsaw, warsaw)).toBeNull();
    expect(changedRrule(NO_RECURRENCE, null, warsaw, warsaw)).toBeUndefined();
  });
});

it('derives positions and the start day from the event', () => {
  expect(monthlyPosition('2027-01-12')).toEqual({ position: '2', positionDay: 'TU' });
  expect(monthlyPosition('2027-01-29')).toEqual({ position: '-1', positionDay: 'FR' });
  expect(ruleStartDateKey({ ...warsaw, startUtcMs: Date.UTC(2027, 0, 5, 23, 30) }, 'UTC')).toBe('2027-01-06');
  expect(ruleStartDateKey(allDay, 'America/New_York')).toBe('2027-01-05');
});

it('reports incomplete rules', () => {
  const daily = { ...NO_RECURRENCE, preset: 'DAILY' as const };
  expect(recurrenceError(daily, '2027-01-05')).toBeNull();
  expect(recurrenceError({ ...daily, interval: '0' }, '2027-01-05')).not.toBeNull();
  expect(recurrenceError({ ...daily, end: 'count' }, '2027-01-05')).not.toBeNull();
  expect(recurrenceError({ ...daily, end: 'until', until: '2027-01-04' }, '2027-01-05')).not.toBeNull();
  expect(recurrenceError({ ...daily, end: 'until', until: '2027-01-05' }, '2027-01-05')).toBeNull();
  expect(recurrenceError({ ...daily, preset: 'CUSTOM' }, '2027-01-05')).not.toBeNull();
});

it('shows the remaining number of events for a part of the series', () => {
  for (const rule of ['FREQ=DAILY;COUNT=10', 'FREQ=MONTHLY;COUNT=10;BYDAY=2WE,4WE']) {
    const rest = remainingRule(rule, 7);
    expect(rest).toBe(rule.replace('10', '7'));
    const state = changeRuleCount(parseRruleToFormState(rule, warsaw), rule, rest);
    expect(state).toEqual(parseRruleToFormState(rest, warsaw));
    expect(changeRuleCount(state, rest, rule)).toEqual(parseRruleToFormState(rule, warsaw));
    expect(changedRrule(state, rest, warsaw, warsaw)).toBeUndefined();
  }
  const edited = { ...parseRruleToFormState('FREQ=DAILY;COUNT=10', warsaw), count: '4' };
  expect(changeRuleCount(edited, 'FREQ=DAILY;COUNT=10', 'FREQ=DAILY;COUNT=7')).toEqual(edited);
  expect(remainingRule('FREQ=DAILY', undefined)).toBe('FREQ=DAILY');
});
