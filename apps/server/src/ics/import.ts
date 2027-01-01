import ICAL from 'ical.js';
import { ICS_IMPORT_MAX_RESOURCES, type IcsImportItem } from '@calvora/shared';
import { ValidationError } from '../services/errors.js';
import { validateImportSource } from './import-validation.js';
import { extractPropTimezone, icalTimeToUtcMs, isValidIanaTimezone } from './timezones.js';

export interface ImportResource {
  item: IcsImportItem;
  rawIcs: string;
}

const MAX_EXPANDED_BYTES = 2 * 1024 * 1024;
const singletonProperties = ['uid', 'dtstamp', 'dtstart', 'dtend', 'due', 'duration',
  'recurrence-id', 'rrule', 'summary', 'status', 'completed'];

function checkSingletons(component: ICAL.Component, names: string[]) {
  for (const name of names) {
    if (component.getAllProperties(name).length > 1) {
      throw new ValidationError(`Repeated ${name.toUpperCase()} property.`);
    }
  }
}

function identifier(component: ICAL.Component, name: string): string {
  const value = component.getFirstPropertyValue(name);
  if (typeof value !== 'string' || !value || value !== value.trim() ||
      Buffer.byteLength(value, 'utf8') > 1024 || /[\p{Cc}\p{Cs}]/u.test(value) ||
      value === '.' || value === '..') {
    throw new ValidationError(`Missing or invalid ${name.toUpperCase()}.`);
  }
  return value;
}

function dateProperty(component: ICAL.Component, name: string, fallback: string) {
  const property = component.getFirstProperty(name);
  if (!property) return null;
  const value = property.getFirstValue();
  if (!(value instanceof ICAL.Time)) throw new ValidationError(`Invalid ${name.toUpperCase()}.`);
  const tzid = extractPropTimezone(property) ?? fallback;
  const utc = icalTimeToUtcMs(value, tzid, fallback);
  if (!Number.isFinite(utc)) throw new ValidationError('Invalid calendar timestamp.');
  return { utc, isDate: value.isDate, tzid };
}

function validateComponent(component: ICAL.Component, calendarTimezone: string) {
  checkSingletons(component, singletonProperties);
  const event = component.name === 'vevent';
  const uid = identifier(component, 'uid');
  if (!(component.getFirstPropertyValue('dtstamp') instanceof ICAL.Time)) {
    throw new ValidationError('Every event and task must include a valid DTSTAMP.');
  }
  const start = dateProperty(component, 'dtstart', calendarTimezone);
  if (event && !start) throw new ValidationError('Every event must include DTSTART.');
  if (component.getFirstProperty(event ? 'due' : 'dtend')) {
    throw new ValidationError('Use DTEND for events and DUE for tasks.');
  }
  const end = dateProperty(component, event ? 'dtend' : 'due', start?.tzid ?? calendarTimezone);
  const duration = component.getFirstProperty('duration');
  if (duration) {
    const value = duration.getFirstValue();
    if (end || !start || !(value instanceof ICAL.Duration) ||
        !Number.isFinite(value.toSeconds()) || value.toSeconds() <= 0) {
      throw new ValidationError('Invalid or conflicting event or task duration.');
    }
  }
  if (start && end && (start.isDate !== end.isDate || end.utc <= start.utc)) {
    throw new ValidationError('End dates must match the start date type and follow the start.');
  }
  const recurrence = dateProperty(component, 'recurrence-id', start?.tzid ?? calendarTimezone);
  const rule = component.getFirstProperty('rrule');
  const recurring = Boolean(rule || component.getFirstProperty('rdate'));
  if (rule && !(rule.getFirstValue() instanceof ICAL.Recur)) {
    throw new ValidationError('Invalid recurrence rule.');
  }
  if (recurrence && (recurring || !event)) {
    throw new ValidationError('Unsupported recurring override or task exception.');
  }
  if (recurring && !start) throw new ValidationError('A recurring item requires DTSTART.');
  for (const name of ['exdate', 'rdate']) {
    for (const property of component.getAllProperties(name)) {
      for (const value of property.getValues()) {
        if (!(value instanceof ICAL.Time) || !start || value.isDate !== start.isDate) {
          throw new ValidationError('Recurrence dates must match the DTSTART date type.');
        }
      }
    }
  }
  // Scheduling objects can cause an upstream server to mail participants on PUT.
  if (component.getFirstProperty('organizer') && component.getFirstProperty('attendee')) {
    throw new ValidationError('Meeting invitations are not supported by this import. No invitations were sent.');
  }
  for (const alarm of component.getAllSubcomponents('valarm')) {
    checkSingletons(alarm, ['action', 'trigger']);
    const action = String(alarm.getFirstPropertyValue('action') ?? '').toUpperCase();
    if (!['DISPLAY', 'AUDIO'].includes(action) || !alarm.getFirstProperty('trigger')) {
      throw new ValidationError('Only display and audio reminders with a trigger are supported.');
    }
  }
  return { uid, component, start, recurrence, recurring };
}

type CheckedComponent = ReturnType<typeof validateComponent>;

function referencedZones(component: ICAL.Component, result: Set<string>) {
  for (const property of component.getAllProperties()) {
    const zone = property.getParameter('tzid');
    if (zone === undefined || zone === null) continue;
    if (typeof zone !== 'string' || !zone || zone !== zone.trim()) {
      throw new ValidationError('Invalid timezone reference.');
    }
    result.add(zone);
    if (property.type === 'date' || property.getValues().some(value =>
      value instanceof ICAL.Time && value.toICALString().endsWith('Z'))) {
      throw new ValidationError('TZID cannot be combined with a date-only or UTC value.');
    }
  }
  for (const child of component.getAllSubcomponents()) referencedZones(child, result);
}

function splitCalendar(source: ICAL.Component, calendarTimezone: string): ImportResource[] {
  checkSingletons(source, ['version', 'prodid', 'method', 'calscale']);
  if (source.name !== 'vcalendar' || source.getFirstPropertyValue('version') !== '2.0') {
    throw new ValidationError('Expected an iCalendar 2.0 file.');
  }
  const method = source.getFirstPropertyValue('method');
  if (method != null && String(method).toUpperCase() !== 'PUBLISH') {
    throw new ValidationError('Import calendar data, not scheduling requests or cancellations.');
  }
  const scale = source.getFirstPropertyValue('calscale');
  if (scale != null && String(scale).toUpperCase() !== 'GREGORIAN') {
    throw new ValidationError('Only Gregorian calendar dates are supported.');
  }
  const zones = new Map<string, string>();
  for (const zone of source.getAllSubcomponents('vtimezone')) {
    checkSingletons(zone, ['tzid']);
    const id = identifier(zone, 'tzid');
    for (const transition of zone.getAllSubcomponents()) {
      checkSingletons(transition, ['dtstart', 'tzoffsetfrom', 'tzoffsetto', 'rrule']);
      const start = transition.getFirstProperty('dtstart');
      const from = transition.getFirstProperty('tzoffsetfrom');
      const to = transition.getFirstProperty('tzoffsetto');
      if (!start || start.type !== 'date-time' || extractPropTimezone(start) !== null ||
          !(start.getFirstValue() instanceof ICAL.Time) ||
          !from || !to || from.type !== 'utc-offset' || to.type !== 'utc-offset' ||
          from.getFirstValue() == null || to.getFirstValue() == null) {
        throw new ValidationError('Timezone transitions require a local DTSTART and both UTC offsets.');
      }
    }
    const encoded = zone.toString();
    if (zones.has(id) && zones.get(id) !== encoded) {
      throw new ValidationError('Conflicting definitions of the same timezone.');
    }
    if (!zone.getAllSubcomponents().length) throw new ValidationError('Incomplete timezone definition.');
    zones.set(id, encoded);
  }
  const groups = new Map<string, CheckedComponent[]>();
  for (const component of source.getAllSubcomponents()) {
    if (component.name === 'vtimezone') continue;
    if (component.name !== 'vevent' && component.name !== 'vtodo') {
      throw new ValidationError('Only events and tasks can be imported.');
    }
    const entry = validateComponent(component, calendarTimezone);
    const group = groups.get(entry.uid) ?? [];
    group.push(entry);
    groups.set(entry.uid, group);
    if (groups.size > ICS_IMPORT_MAX_RESOURCES) {
      throw new ValidationError(`Import at most ${ICS_IMPORT_MAX_RESOURCES} events, series or tasks at once.`);
    }
  }
  if (!groups.size) throw new ValidationError('The calendar contains no events or tasks.');

  const resources: ImportResource[] = [];
  let expandedBytes = 0;
  for (const [uid, group] of groups) {
    const masters = group.filter(item => !item.recurrence);
    const master = masters[0];
    if (!master || masters.length !== 1 || group.some(item => item.component.name !== master.component.name)) {
      throw new ValidationError('Each UID must have exactly one master event or task.');
    }
    const overrides = group.filter(item => item.recurrence);
    const seen = new Set<number>();
    for (const override of overrides) {
      const recurrence = override.recurrence!;
      if (!master.recurring || master.start?.isDate !== recurrence.isDate || seen.has(recurrence.utc)) {
        throw new ValidationError('Invalid or repeated recurrence exception.');
      }
      seen.add(recurrence.utc);
    }
    const ordered = [master, ...overrides];
    const references = new Set<string>();
    for (const entry of ordered) referencedZones(entry.component, references);
    const definitions: string[] = [];
    for (const id of references) {
      const definition = zones.get(id);
      if (definition) definitions.push(definition);
      else if (!isValidIanaTimezone(id)) throw new ValidationError('A referenced timezone is not defined.');
    }
    // Keep complete components, never rebuild from summaries or SQLite projections.
    const rawIcs = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calvora//CalDAV Client//EN',
      ...definitions, ...ordered.map(entry => entry.component.toString()), 'END:VCALENDAR', '',
    ].join('\r\n');
    expandedBytes += Buffer.byteLength(rawIcs, 'utf8');
    if (expandedBytes > MAX_EXPANDED_BYTES) {
      throw new ValidationError('Too much repeated timezone data. Split this file into smaller imports.');
    }
    const summary = master.component.getFirstPropertyValue('summary');
    resources.push({
      item: {
        uid, componentType: master.component.name === 'vevent' ? 'VEVENT' : 'VTODO',
        summary: typeof summary === 'string' ? summary : '', overrides: overrides.length,
      },
      rawIcs,
    });
  }
  return resources;
}

export function readImportResources(ics: string, calendarTimezone: string): ImportResource[] {
  const source = validateImportSource(ics);
  try {
    return splitCalendar(ICAL.Component.fromString(source), calendarTimezone);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    // Parser errors can contain private calendar content. Never log or return it.
    throw new ValidationError('The iCalendar file contains malformed or unsupported data.');
  }
}
