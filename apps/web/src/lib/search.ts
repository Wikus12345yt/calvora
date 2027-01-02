import type { CalendarDto, SearchParams } from '@calvora/shared';

export type SearchFilters = Pick<SearchParams, 'calendarIds' | 'type' | 'status' | 'from' | 'to'>;

const fold = (value: string) => value.normalize('NFC').toLowerCase();

function isDateKey(value: string): boolean {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value); // Rejects 02-30.
}

/**
 * Splits calendar:, after:, type: and status: operators from the search text.
 * Values with spaces need quotes. An operator without a value is ordinary text.
 */
export function parseSearchInput(text: string, calendars: Pick<CalendarDto, 'id' | 'displayName'>[]) {
  const filters: SearchFilters = {};
  const invalid: string[] = [];
  const q = text.replace(/(?:^|\s)(calendar|after|type|status):("[^"]+"|[^\s"]\S*)(?=\s|$)/gi,
    (token: string, name: string, raw: string) => {
      const value = fold(raw.replace(/^"|"$/g, '').trim());
      let ok = false;
      switch (name.toLowerCase()) {
        case 'calendar': {
          const exact = calendars.filter((c) => fold(c.displayName) === value);
          const found = exact.length ? exact : calendars.filter((c) => fold(c.displayName).includes(value));
          ok = value !== '' && found.length > 0;
          if (ok) filters.calendarIds = found.map((c) => c.id).join(',');
          break;
        }
        case 'after':
          ok = isDateKey(value);
          if (ok) filters.from = value;
          break;
        case 'type':
          if (value === 'event' || value === 'task') { ok = true; filters.type = value; }
          break;
        default:
          if (value === 'open' || value === 'completed' || value === 'overdue') { ok = true; filters.status = value; }
      }
      if (!ok) invalid.push(token.trim());
      return '';
    });
  return { q: q.trim(), filters, invalid };
}
