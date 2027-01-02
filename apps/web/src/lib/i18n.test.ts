import { afterEach, describe, expect, it } from 'vitest';
import { formatHeaderRangeLabel, formatShortDayLabel } from './datetime';
import { resolveLanguage, setLanguage, t, tn } from './i18n';
import { pl, plurals } from './messages';
import { formatReminder } from './reminders';

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

afterEach(() => setLanguage('en'));

describe('interface language', () => {
  it.each([
    ['pl', 'en-US', 'pl'], ['en', 'pl-PL', 'en'], [null, 'pl-PL', 'pl'], [null, 'de', 'en'],
    ['damaged', 'pl', 'pl'], [null, undefined, 'en'],
  ] as const)('resolves saved %s and browser %s to %s', (saved, browser, expected) => {
    expect(resolveLanguage(saved, browser)).toBe(expected);
  });

  it('keeps every placeholder in the Polish text', () => {
    for (const [en, text] of Object.entries(pl)) expect(placeholders(text), en).toEqual(placeholders(en));
    for (const { en, pl: forms } of Object.values(plurals)) {
      for (const text of [...Object.values(en), ...Object.values(forms)]) expect(placeholders(text)).toEqual(['{count}']);
    }
  });

  it('inserts user text literally', () => {
    setLanguage('pl');
    expect(t('Toggle {name}', { name: '$& {name}' })).toBe('Pokaż lub ukryj $& {name}');
  });

  it.each([[1, '1 wynik'], [2, '2 wyniki'], [5, '5 wyników'], [12, '12 wyników'], [22, '22 wyniki'], [0, '0 wyników']])(
    'uses the Polish plural form for %i', (count, text) => {
      setLanguage('pl');
      expect(tn('results', count)).toBe(text);
    },
  );

  it('localizes dates and reminders', () => {
    setLanguage('pl');
    expect(formatHeaderRangeLabel('month', '2026-06-10', 'UTC')).toBe('czerwiec 2026');
    expect(formatHeaderRangeLabel('week', '2026-06-10', 'UTC')).toMatch(/^8\s?–\s?14 cze 2026$/);
    expect(formatShortDayLabel('2026-06-10').weekday).toMatch(/^śr/);
    expect(formatReminder(60)).toBe('1 godzinę wcześniej');
    setLanguage('en');
    expect(formatHeaderRangeLabel('week', '2026-06-10', 'UTC')).toBe('Jun 8 – 14, 2026');
    expect(formatReminder(60)).toBe('1 hour before');
  });
});
