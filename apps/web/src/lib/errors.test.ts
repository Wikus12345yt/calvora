import { afterEach, describe, expect, it } from 'vitest';
import { ApiClientError } from '../api/client';
import { errorText, serverText } from './errors';
import { setLanguage } from './i18n';
import { pl } from './messages';

const text = (code: string, message: string, status = 400) => errorText(new ApiClientError(status, code, message));

afterEach(() => setLanguage('en'));

describe('server error texts', () => {
  it('translates by code, and by message where one code covers several', () => {
    setLanguage('pl');
    expect(text('UNDO_CHANGED', 'reworded later', 409)).toContain('Niczego nie przywrócono');
    expect(text('VALIDATION_ERROR', 'Calendar is read-only')).toBe('Kalendarz jest tylko do odczytu');
    expect(text('NOT_FOUND', 'Todo not found', 404)).toBe('Nie znaleziono zadania');
    expect(text('UNAUTHORIZED', 'Invalid CalDAV username or password', 401)).toContain('hasło');
    expect(text('UNAUTHORIZED', 'Invalid or expired session', 401)).toContain('Sesja wygasła');
  });

  it('keeps the values carried by a message', () => {
    setLanguage('pl');
    expect(text('RATE_LIMITED', 'Too many connection attempts. Try again in 42 seconds.', 429))
      .toBe('Zbyt wiele prób połączenia. Spróbuj ponownie za 42 s.');
    expect(text('CALDAV_UPSTREAM_ERROR', 'PUT /u/private.ics failed with HTTP 507', 502)).toBe('Serwer CalDAV zgłosił błąd (HTTP 507).');
    expect(text('VALIDATION_ERROR', 'Repeated DTSTART property.')).toContain('DTSTART');
    expect(text('VALIDATION_ERROR', 'Import at most 100 events, series or tasks at once.')).toContain('100');
    expect(text('CALDAV_UPSTREAM_ERROR', 'Cannot reach CalDAV server: boom', 502)).toBe(pl['Failed to reach CalDAV server']);
  });

  it('falls back to the server message, and never to a blank text', () => {
    setLanguage('pl');
    expect(text('BRAND_NEW', 'Something specific.')).toBe('Something specific.');
    expect(text('constructor', 'toString')).toBe('toString');
    expect(text('BRAND_NEW', '')).toBe(pl['Unexpected error occurred.']);
    expect(text('HTTP_502', 'Bad Gateway', 502)).toBe('Serwer Calvora zgłosił błąd (HTTP 502).');
    expect(errorText(new TypeError('Failed to fetch'))).toContain('Sprawdź połączenie');
    expect(errorText(new Error('Local'))).toBe('Local');
    expect(errorText(null)).toBe(pl['Unexpected error occurred.']);
  });

  it('shows English to English users', () => {
    expect(text('CALDAV_UPSTREAM_ERROR', 'Failed to reach CalDAV server', 502)).toBe('Failed to reach CalDAV server');
    expect(serverText('Import stopped before this item was sent.')).toBe('Import stopped before this item was sent.');
  });
});
