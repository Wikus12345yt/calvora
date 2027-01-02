import { ApiClientError } from '../api/client';
import { t } from './i18n';
import { pl, type MessageKey } from './messages';

/** Codes that always mean one thing. Their server text may be more technical than what is shown. */
const CODES: Record<string, MessageKey> = {
  UNAUTHORIZED: 'Your session has expired. Sign in again.',
  CALDAV_AUTH_FAILED: 'The CalDAV server refused access. Check your password and calendar permissions.',
  CALDAV_ORIGIN_DENIED: 'This CalDAV server is not allowed.',
  ORIGIN_DENIED: 'The request was blocked because it came from another address. Check the server configuration.',
  ETAG_CONFLICT: 'The item was changed on the server in the meantime.',
  PAYLOAD_TOO_LARGE: 'The data sent is too large.',
  INVALID_JSON: 'The server could not read the request.',
  INTERNAL_ERROR: 'Internal server error',
  CALENDAR_WRITE_DENIED: 'The CalDAV server denied this calendar change.',
  CALENDAR_READ_ONLY: 'This calendar is read-only.',
  IMPORT_TOO_LARGE: 'Choose a non-empty .ics file of at most 256 KiB.',
  IMPORT_UNSUPPORTED_COMPONENT: 'The selected calendar does not support all items in this file. Select another calendar.',
  IMPORT_PREVIEW_STALE: 'This preview has expired or changed. Preview the file again.',
  IMPORT_COLLECTION_TOO_LARGE: 'Duplicate checking supports calendars with up to 10,000 saved resources.',
  IMPORT_SYNC_REQUIRED: 'Too many changes since the last sync. Synchronize and preview the file again.',
  IMPORT_CALENDAR_MISSING: 'The destination is no longer available.',
  INVALID_CALENDAR_RESOURCE: 'A saved calendar resource cannot be exported safely. Synchronize and try again.',
  EXPORT_TIMEZONE_CONFLICT: 'This calendar contains incompatible definitions of the same timezone. Export individual events instead.',
  EMPTY_CALENDAR: 'This calendar has no saved events or tasks to export.',
  EXPORT_NOT_SYNCED: 'Finish pending changes and resolve synchronization conflicts before exporting.',
  EXPORT_SYNC_INCOMPLETE: 'Complete a successful synchronization before exporting the full calendar.',
  EXPORT_TOO_LARGE: 'Export exceeds the limit of 16 MiB or 10,000 saved resources. Export individual events instead.',
  INVALID_EXPORT: 'The server did not return an iCalendar file.',
  EMPTY_EXPORT: 'The downloaded calendar file was empty.',
  UNDO_EXPIRED: 'This deletion can no longer be undone.',
  UNDO_CHANGED: 'The item changed on the server after it was deleted. Nothing was restored.',
};

/** Messages that carry a value. The parameter names match the groups. */
const PATTERNS: Array<[RegExp, MessageKey]> = [
  [/^Too many connection attempts\. Try again in (?<seconds>\d+) seconds\.$/, 'Too many connection attempts. Try again in {seconds} s.'],
  [/^Cannot reach CalDAV server\b/, 'Failed to reach CalDAV server'],
  [/\b(?:HTTP|DAV) (?<status>\d{3})\b/, 'The CalDAV server reported an error (HTTP {status}).'],
  [/^Repeated (?<name>[A-Z-]+) property\.$/, 'The file repeats the {name} property.'],
  [/^(?:Missing or invalid|Invalid) (?<name>[A-Z-]+)\.$/, 'The file has a missing or invalid {name} value.'],
  [/^Import at most (?<count>\d+) events, series or tasks at once\.$/, 'Import at most {count} events, series or tasks at once.'],
];

/** Translates a text written by the server. Every known one is a key in the dictionary. */
export function serverText(message: string): string {
  if (Object.hasOwn(pl, message)) return t(message as MessageKey);
  for (const [pattern, key] of PATTERNS) {
    const match = pattern.exec(message);
    if (match) return t(key, match.groups);
  }
  return message;
}

/** Text for any failed request. An unknown code falls back to the message from the server. */
export function errorText(error: unknown): string {
  if (error instanceof ApiClientError) {
    // The login screen uses the same code as an expired session.
    if (error.message === 'Invalid CalDAV username or password') return serverText(error.message);
    if (Object.hasOwn(CODES, error.code)) return t(CODES[error.code]!);
    // No structured error: the answer came from a proxy, or the server is down.
    if (error.code.startsWith('HTTP_')) return t('The Calvora server reported an error (HTTP {status}).', { status: error.status });
    return serverText(error.message) || t('Unexpected error occurred.');
  }
  // fetch() rejects with a TypeError whose text depends on the browser.
  if (error instanceof TypeError) return t('Could not reach the Calvora server. Check your connection.');
  return (error instanceof Error && error.message) || t('Unexpected error occurred.');
}
