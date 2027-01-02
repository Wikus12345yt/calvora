import { describe, expect, it } from 'vitest';
import { parseSearchInput } from './search';

const calendars = [
  { id: 'a', displayName: 'Praca' }, { id: 'b', displayName: 'Praca zdalna' }, { id: 'c', displayName: 'Dom i Łódź' },
];
const parse = (text: string) => parseSearchInput(text, calendars);

describe('search operators', () => {
  it('leaves ordinary text alone', () => {
    for (const q of ['plan', 'two  spaces', 'type:', 'type: task', 'note:after:2027-01-01', 'https://x.test/a', '"quoted"']) {
      expect(parse(q)).toEqual({ q, filters: {}, invalid: [] });
    }
  });

  it('reads every operator in any position and case', () => {
    expect(parse('  Type:TASK status:open dentist AFTER:2027-01-31 calendar:"dom i łódź"  ')).toEqual({
      q: 'dentist', filters: { type: 'task', status: 'open', from: '2027-01-31', calendarIds: 'c' }, invalid: [],
    });
    expect(parse('status:overdue')).toEqual({ q: '', filters: { status: 'overdue' }, invalid: [] });
  });

  it('prefers an exact calendar name over partial matches', () => {
    expect(parse('calendar:praca').filters.calendarIds).toBe('a');
    expect(parse('calendar:prac').filters.calendarIds).toBe('a,b');
  });

  it('reports values it cannot use instead of ignoring them', () => {
    expect(parse('plan after:2027-02-30 type:note status:x calendar:none')).toEqual({
      q: 'plan', filters: {}, invalid: ['after:2027-02-30', 'type:note', 'status:x', 'calendar:none'],
    });
  });
});
