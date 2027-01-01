import { ICS_IMPORT_MAX_BYTES } from '@calvora/shared';
import { AppError, ValidationError } from '../services/errors.js';

// ical.js accepts mismatched END markers and normalizes dates and RRULE intervals.
// Validate the original content lines before those distinctions are lost.
const children = new Map<string, string[]>([
  ['VCALENDAR', ['VEVENT', 'VTODO', 'VTIMEZONE']],
  ['VEVENT', ['VALARM']],
  ['VTODO', ['VALARM']],
  ['VTIMEZONE', ['STANDARD', 'DAYLIGHT']],
]);
const dates = new Set(['DTSTART', 'DTEND', 'DUE', 'RECURRENCE-ID', 'EXDATE', 'RDATE']);
const timestamps = new Set(['DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'COMPLETED']);

function checkDate(value: string, utcOnly = false) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(value);
  if (!match || (utcOnly && !value.endsWith('Z'))) {
    throw new ValidationError('Expected an iCalendar date or date-time.');
  }
  const [, year, month, day, hour = '00', minute = '00', second = '00'] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) {
    throw new ValidationError('The file contains an impossible calendar date or time.');
  }
}

const recurrenceNumbers = new Map<string, { min: number; max: number; signed?: boolean }>([
  ['BYSECOND', { min: 0, max: 60 }],
  ['BYMINUTE', { min: 0, max: 59 }],
  ['BYHOUR', { min: 0, max: 23 }],
  ['BYMONTH', { min: 1, max: 12 }],
  ['BYMONTHDAY', { min: 1, max: 31, signed: true }],
  ['BYYEARDAY', { min: 1, max: 366, signed: true }],
  ['BYWEEKNO', { min: 1, max: 53, signed: true }],
  ['BYSETPOS', { min: 1, max: 366, signed: true }],
]);

const weekday = /^(MO|TU|WE|TH|FR|SA|SU)$/;

function checkRule(value: string) {
  const parts = new Map<string, string>();
  for (const field of value.toUpperCase().split(';')) {
    const pair = /^([A-Z]+)=([A-Z0-9,+-]+)$/.exec(field);
    if (!pair || parts.has(pair[1]!)) throw new ValidationError('Invalid or repeated recurrence field.');
    const [, name, data] = pair;
    if (name === 'COUNT' || name === 'INTERVAL') {
      if (!/^\d+$/.test(data!) || Number(data) < 1 || Number(data) > 2_147_483_647) {
        throw new ValidationError('Recurrence count and interval must be positive integers.');
      }
    } else if (name === 'UNTIL') {
      checkDate(data!);
    } else if (name === 'WKST') {
      if (!weekday.test(data!)) throw new ValidationError('Invalid recurrence week start.');
    } else if (name === 'BYDAY') {
      for (const day of data!.split(',')) {
        const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(day);
        if (!match || (match[1] !== undefined && (Number(match[1]) === 0 || Math.abs(Number(match[1])) > 53))) {
          throw new ValidationError('Invalid recurrence weekday.');
        }
      }
    } else if (name !== 'FREQ') {
      const bounds = recurrenceNumbers.get(name!);
      if (!bounds) throw new ValidationError('Unsupported recurrence field.');
      for (const item of data!.split(',')) {
        const syntax = bounds.signed ? /^[+-]?\d+$/ : /^\d+$/;
        const magnitude = Math.abs(Number(item));
        if (!syntax.test(item) || magnitude < bounds.min || magnitude > bounds.max) {
          throw new ValidationError('Recurrence field outside its allowed range.');
        }
      }
    }
    parts.set(name!, data!);
  }
  if (!/^(DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(parts.get('FREQ') ?? '')) {
    throw new ValidationError('Import supports daily, weekly, monthly and yearly recurrence rules.');
  }
  if (parts.has('COUNT') && parts.has('UNTIL')) {
    throw new ValidationError('Use either COUNT or UNTIL in a recurrence rule, not both.');
  }
  const frequency = parts.get('FREQ');
  const ordinalWeekday = parts.get('BYDAY')?.split(',').some(day => !weekday.test(day));
  if ((parts.has('BYWEEKNO') && frequency !== 'YEARLY') ||
      (parts.has('BYYEARDAY') && frequency !== 'YEARLY') ||
      (parts.has('BYMONTHDAY') && frequency === 'WEEKLY') ||
      (ordinalWeekday && (frequency !== 'MONTHLY' && frequency !== 'YEARLY' || parts.has('BYWEEKNO'))) ||
      (parts.has('BYSETPOS') && !Array.from(parts.keys()).some(key => key.startsWith('BY') && key !== 'BYSETPOS'))) {
    throw new ValidationError('Incompatible recurrence fields.');
  }
}

// A parameter such as CN="Team: planning" can itself contain a colon.
function valueSeparator(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line[i] === ':') return i;
  }
  throw new ValidationError('An iCalendar property is missing its value separator.');
}

// Read VALUE parameters before ical.js can normalize a DATE-TIME into a DATE.
// Quoted parameter values may contain semicolons and must remain a single token.
function dateValueType(head: string): 'DATE' | 'DATE-TIME' {
  const parameters = head.match(/(?:[^;"]|"[^"]*")+/g) ?? [];
  let declared: 'DATE' | 'DATE-TIME' | undefined;
  for (const parameter of parameters.slice(1)) {
    if (!/^VALUE=/i.test(parameter)) continue;
    const type = parameter.slice(6).replace(/^"([^"]*)"$/, '$1').toUpperCase();
    if (declared || (type !== 'DATE' && type !== 'DATE-TIME')) {
      throw new ValidationError('Invalid or repeated calendar date type.');
    }
    declared = type;
  }
  return declared ?? 'DATE-TIME';
}

export function validateImportSource(ics: string): string {
  if (Buffer.byteLength(ics, 'utf8') > ICS_IMPORT_MAX_BYTES) {
    throw new AppError(413, 'IMPORT_TOO_LARGE', 'Select an iCalendar file of at most 256 KiB.');
  }
  const unfolded = ics.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').replaceAll('\r\n', '\n');
  if (/[\u0000-\u0008\u000b-\u001f\u007f\p{Cs}]/u.test(unfolded)) {
    throw new ValidationError('Use a UTF-8 iCalendar file without control characters.');
  }
  const stack: string[] = [];
  let components = 0;
  let properties = 0;
  for (const line of unfolded.split('\n')) {
    if (!line) continue;
    const colon = valueSeparator(line);
    const head = line.slice(0, colon);
    const name = head.split(';', 1)[0]!.toUpperCase();
    const value = line.slice(colon + 1);
    const parent = stack.at(-1);
    if (!/^[A-Z0-9-]+$/.test(name)) throw new ValidationError('Invalid iCalendar property name.');
    if (name === 'BEGIN' || name === 'END') {
      const component = value.toUpperCase();
      if (head.length !== name.length) throw new ValidationError('Invalid component boundary.');
      if (name === 'BEGIN') {
        const allowed = parent ? children.get(parent)?.includes(component) : !components && component === 'VCALENDAR';
        if (!allowed) throw new ValidationError('Expected one calendar containing events, tasks and timezones.');
        if (++components > 1500) throw new ValidationError('The file contains too many nested components.');
        stack.push(component);
      } else if (stack.pop() !== component) {
        throw new ValidationError('Mismatched iCalendar component boundaries.');
      }
      continue;
    }
    if (!parent || ++properties > 12000) throw new ValidationError('Unexpected or excessive iCalendar properties.');
    if (dates.has(name) || timestamps.has(name)) {
      const dateOnly = dateValueType(head) === 'DATE';
      const timestamp = timestamps.has(name);
      const values = name === 'RDATE' || name === 'EXDATE' ? value.split(',') : [value];
      for (const date of values) {
        if ((timestamp && dateOnly) || dateOnly !== (date.length === 8)) {
          throw new ValidationError('The date value does not match its declared iCalendar type.');
        }
        checkDate(date, timestamp);
      }
    }
    if (name === 'TZOFFSETFROM' || name === 'TZOFFSETTO') {
      if (!/^[+-](?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d)?$/.test(value) || /^-0000(?:00)?$/.test(value)) {
        throw new ValidationError('Invalid timezone offset.');
      }
    }
    if (name === 'RRULE') checkRule(value);
  }
  if (!components || stack.length) throw new ValidationError('The iCalendar file is incomplete.');
  return unfolded;
}
