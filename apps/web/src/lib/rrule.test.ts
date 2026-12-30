import { expect, it } from 'vitest';
import { buildRruleFromFormState, parseRruleToFormState } from './rrule';

it('keeps weekday and count constraints when reopening the event form', () => {
  const rule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=7';
  const form = parseRruleToFormState(`RRULE:${rule}`);
  expect(form.preset).toBe('WEEKDAYS');
  expect(buildRruleFromFormState(form)).toBe(rule);
});

it('does not simplify rules outside the supported presets', () => {
  const rule = 'FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20261231T230000Z';
  const form = parseRruleToFormState(rule);
  expect(form.preset).toBe('CUSTOM');
  expect(buildRruleFromFormState(form)).toBe(rule);
});
