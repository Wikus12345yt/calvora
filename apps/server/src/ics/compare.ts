import ICAL from 'ical.js';
import type { ConflictField, ConflictVersion } from '@calvora/shared';
import { parseCalendarObject } from './parser.js';
import { extractPropTimezone } from './timezones.js';

/** Rewritten on every save, so they say nothing about what the user changed. */
const BOOKKEEPING = new Set(['dtstamp', 'created', 'last-modified', 'sequence']);
const FIELD_PROPERTIES: Partial<Record<ConflictField, string[]>> = {
  summary: ['summary'],
  start: ['dtstart'],
  end: ['dtend', 'duration'],
  due: ['due'],
  status: ['status', 'percent-complete', 'completed'],
  location: ['location'],
  description: ['description'],
};

function readItems(rawIcs: string): { items: ICAL.Component[]; main: ICAL.Component } {
  const items = ICAL.Component.fromString(rawIcs).getAllSubcomponents()
    .filter((item) => item.name === 'vevent' || item.name === 'vtodo');
  const main = items.find((item) => !item.getFirstProperty('recurrence-id')) ?? items[0];
  if (!main) throw new Error('iCalendar object contains neither VEVENT nor VTODO');
  return { items, main };
}

export function readVersion(rawIcs: string, calendarTz: string): ConflictVersion {
  const parsed = parseCalendarObject(rawIcs, calendarTz);
  const { items, main } = readItems(rawIcs);
  const event = parsed.events.find((item) => item.isMaster) ?? parsed.events[0];
  const todo = parsed.todo;
  const due = main.getFirstPropertyValue('due');
  const exceptions = items.filter((item) => item.getFirstProperty('recurrence-id')).length;
  return {
    summary: event?.summary ?? todo?.summary ?? '',
    startAtUtc: event?.startAtUtc ?? null,
    endAtUtc: event?.endAtUtc ?? null,
    isAllDay: event?.isAllDay ?? false,
    dueAtUtc: todo?.dueAtUtc ?? null,
    dueIsAllDay: due instanceof ICAL.Time && due.isDate,
    status: todo?.status ?? null,
    percentComplete: todo?.percentComplete ?? null,
    location: String(main.getFirstPropertyValue('location') ?? '') || null,
    description: event?.description ?? todo?.description ?? null,
    isSeries: exceptions > 0 || Boolean(main.getFirstProperty('rrule') || main.getFirstProperty('rdate')),
    exceptionCount: main.getAllProperties('exdate').reduce((sum, prop) => sum + prop.getValues().length, exceptions),
  };
}

const stable = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
    : item);

/** Order-independent content, because servers may reorder properties and components. */
function canonical(component: ICAL.Component, shown: ReadonlySet<string> = new Set()): string {
  const properties = component.getAllProperties()
    .filter((prop) => !BOOKKEEPING.has(prop.name) && !shown.has(prop.name))
    .map((prop) => stable(prop.toJSON()));
  return stable([component.name, properties.sort(),
    component.getAllSubcomponents().map((child) => canonical(child)).sort()]);
}

export function sameContent(a: string, b: string): boolean {
  const read = (raw: string) => stable(readItems(raw).items.map((item) => canonical(item)).sort());
  return read(a) === read(b);
}

function timezoneOf(rawIcs: string, name: string): string | null {
  const property = readItems(rawIcs).main.getFirstProperty(name);
  const value = property?.getFirstValue();
  return property && value instanceof ICAL.Time && !value.isDate ? extractPropTimezone(property) ?? 'floating' : null;
}

export function compareVersions(
  localIcs: string,
  remoteIcs: string,
  local: ConflictVersion,
  remote: ConflictVersion,
): { differences: ConflictField[]; hiddenDifferences: boolean } {
  const differ = (...keys: Array<keyof ConflictVersion>) => keys.some((key) => local[key] !== remote[key]);
  const checks: Record<ConflictField, boolean> = {
    summary: differ('summary'),
    start: differ('startAtUtc', 'isAllDay'),
    end: differ('endAtUtc', 'isAllDay'),
    due: differ('dueAtUtc', 'dueIsAllDay'),
    status: differ('status', 'percentComplete'),
    location: differ('location'),
    description: differ('description'),
    series: differ('isSeries', 'exceptionCount'),
  };
  const differences = (Object.keys(checks) as ConflictField[]).filter((field) => checks[field]);
  const shown = new Set(differences.flatMap((field) => FIELD_PROPERTIES[field] ?? []));
  const rest = (raw: string) => {
    const { items, main } = readItems(raw);
    return stable(items.map((item) => canonical(item, item === main ? shown : undefined)).sort());
  };
  // A time already shown as different can still hide a change of timezone.
  const otherTimezone = ['dtstart', 'due'].some((name) => {
    const [a, b] = [timezoneOf(localIcs, name), timezoneOf(remoteIcs, name)];
    return a !== null && b !== null && a !== b;
  });
  return { differences, hiddenDifferences: otherTimezone || rest(localIcs) !== rest(remoteIcs) };
}

/** Same item or series under another UID. Exceptions must move with their series. */
export function replaceUid(rawIcs: string, uid: string): string {
  const calendar = ICAL.Component.fromString(rawIcs);
  for (const item of calendar.getAllSubcomponents()) {
    if (item.name === 'vevent' || item.name === 'vtodo') item.updatePropertyWithValue('uid', uid);
  }
  return calendar.toString();
}

/** Creating a second copy of a meeting can make the server mail its participants. */
export function isMeeting(rawIcs: string): boolean {
  return readItems(rawIcs).items.some((item) => item.getFirstProperty('organizer') && item.getFirstProperty('attendee'));
}
