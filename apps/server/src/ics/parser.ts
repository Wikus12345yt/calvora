import ICAL from 'ical.js';
import type { ComponentType, TodoStatus } from '@calvora/shared';
import {
  extractPropTimezone,
  formatRecurrenceKey,
  icalTimeToUtcMs,
} from './timezones.js';

export interface ParsedEventComponent {
  uid: string;
  recurrenceId: string | null;
  isMaster: boolean;
  summary: string;
  description: string | null;
  location: string | null;
  status: string | null;
  isAllDay: boolean;
  timezone: string | null;
  startAtUtc: number;
  endAtUtc: number;
  dtstartRaw: string;
  dtendRaw: string;
  rrule: string | null;
  exdates: string[];
  recurrenceUntilUtc: number | null;
  hasRecurrence: boolean;
  linkedTodoUid: string | null;
}

export interface ParsedTodoComponent {
  uid: string;
  summary: string;
  description: string | null;
  status: TodoStatus;
  priority: number;
  percentComplete: number;
  dueAtUtc: number | null;
  dtstartUtc: number | null;
  completedAtUtc: number | null;
  estimatedMinutes: number;
  categories: string[];
}

export interface ParsedCalendarObject {
  uid: string;
  componentType: ComponentType;
  events: ParsedEventComponent[];
  todo: ParsedTodoComponent | null;
}

function getStringProp(comp: ICAL.Component, name: string): string | null {
  const val = comp.getFirstPropertyValue(name);
  if (val === null || val === undefined) return null;
  const str = String(val);
  return str.length > 0 ? str : null;
}

function parseTodoStatus(raw: string | null): TodoStatus {
  switch (raw?.toUpperCase()) {
    case 'IN-PROCESS':
      return 'IN-PROCESS';
    case 'COMPLETED':
      return 'COMPLETED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'NEEDS-ACTION';
  }
}

function extractExdates(vevent: ICAL.Component, fallbackTz: string): string[] {
  const exdateProps = vevent.getAllProperties('exdate');
  const keys: string[] = [];
  for (const prop of exdateProps) {
    const tzid = extractPropTimezone(prop);
    const values = prop.getValues();
    for (const val of values) {
      if (val instanceof ICAL.Time) {
        const utcMs = icalTimeToUtcMs(val, tzid, fallbackTz);
        keys.push(formatRecurrenceKey(utcMs, val.isDate));
      }
    }
  }
  return keys;
}

function computeEndUtc(
  vevent: ICAL.Component,
  startTime: ICAL.Time,
  startAtUtc: number,
  fallbackTz: string,
): { endAtUtc: number; dtendRaw: string } {
  const dtendProp = vevent.getFirstProperty('dtend');
  if (dtendProp) {
    const endVal = dtendProp.getFirstValue();
    if (endVal instanceof ICAL.Time) {
      const endTz = extractPropTimezone(dtendProp) ?? fallbackTz;
      const endAtUtc = icalTimeToUtcMs(endVal, endTz, fallbackTz);
      return {
        endAtUtc: Math.max(endAtUtc, startAtUtc),
        dtendRaw: dtendProp.toICALString(),
      };
    }
  }

  const durationProp = vevent.getFirstProperty('duration');
  if (durationProp) {
    const durVal = durationProp.getFirstValue();
    if (durVal instanceof ICAL.Duration) {
      const ms = durVal.toSeconds() * 1000;
      return {
        endAtUtc: Math.max(startAtUtc + ms, startAtUtc),
        dtendRaw: durationProp.toICALString(),
      };
    }
  }

  const defaultMs = startTime.isDate ? 86_400_000 : 0;
  return {
    endAtUtc: startAtUtc + defaultMs,
    dtendRaw: '',
  };
}

function parseVEvent(vevent: ICAL.Component, calendarTz: string): ParsedEventComponent {
  const uid = getStringProp(vevent, 'uid') ?? '';
  const dtstartProp = vevent.getFirstProperty('dtstart');
  if (!dtstartProp) {
    throw new Error(`VEVENT ${uid || '(unknown)'} is missing DTSTART`);
  }
  const dtstartVal = dtstartProp.getFirstValue();
  if (!(dtstartVal instanceof ICAL.Time)) {
    throw new Error(`VEVENT ${uid || '(unknown)'} has invalid DTSTART`);
  }

  const timezone = extractPropTimezone(dtstartProp) ?? (dtstartVal.isDate ? null : calendarTz);
  const effectiveTz = timezone ?? calendarTz;
  const startAtUtc = icalTimeToUtcMs(dtstartVal, timezone, effectiveTz);
  const { endAtUtc, dtendRaw } = computeEndUtc(vevent, dtstartVal, startAtUtc, effectiveTz);

  const recIdProp = vevent.getFirstProperty('recurrence-id');
  let recurrenceId: string | null = null;
  if (recIdProp) {
    const recVal = recIdProp.getFirstValue();
    if (recVal instanceof ICAL.Time) {
      const recTz = extractPropTimezone(recIdProp) ?? effectiveTz;
      const recUtc = icalTimeToUtcMs(recVal, recTz, effectiveTz);
      recurrenceId = formatRecurrenceKey(recUtc, recVal.isDate);
    }
  }

  const rruleProp = vevent.getFirstProperty('rrule');
  let rrule: string | null = null;
  let recurrenceUntilUtc: number | null = null;
  if (rruleProp) {
    const rruleVal = rruleProp.getFirstValue();
    if (rruleVal instanceof ICAL.Recur) {
      rrule = rruleVal.toString();
      if (rruleVal.until) {
        recurrenceUntilUtc = icalTimeToUtcMs(rruleVal.until, rruleVal.until.zone?.tzid, effectiveTz);
      }
    } else if (typeof rruleVal === 'string') {
      rrule = rruleVal;
    }
  }

  const rdateProps = vevent.getAllProperties('rdate');
  const hasRecurrence = Boolean(rrule) || rdateProps.length > 0;
  const exdates = extractExdates(vevent, effectiveTz);

  return {
    uid,
    recurrenceId,
    isMaster: recurrenceId === null,
    summary: getStringProp(vevent, 'summary') ?? '',
    description: getStringProp(vevent, 'description'),
    location: getStringProp(vevent, 'location'),
    status: getStringProp(vevent, 'status'),
    isAllDay: dtstartVal.isDate,
    timezone,
    startAtUtc,
    endAtUtc,
    dtstartRaw: dtstartProp.toICALString(),
    dtendRaw,
    rrule,
    exdates,
    recurrenceUntilUtc,
    hasRecurrence,
    linkedTodoUid: getStringProp(vevent, 'x-calvora-todo-uid'),
  };
}

/** Read from the stored resource so rows cached by older versions need no migration. */
export function dueIsDate(rawIcs: string): boolean {
  return /^DUE(?:;[^:\r\n]*)?:\d{8}[ \t]*\r?$/im.test(rawIcs);
}

function parseVTodo(vtodo: ICAL.Component, calendarTz: string): ParsedTodoComponent {
  const uid = getStringProp(vtodo, 'uid') ?? '';
  const summary = getStringProp(vtodo, 'summary') ?? '';
  const description = getStringProp(vtodo, 'description');
  const status = parseTodoStatus(getStringProp(vtodo, 'status'));

  const rawPriority = Number(vtodo.getFirstPropertyValue('priority') ?? 0);
  const priority = Number.isFinite(rawPriority)
    ? Math.min(9, Math.max(0, Math.trunc(rawPriority)))
    : 0;

  const rawPct = Number(
    vtodo.getFirstPropertyValue('percent-complete') ?? (status === 'COMPLETED' ? 100 : 0),
  );
  const percentComplete = Number.isFinite(rawPct)
    ? Math.min(100, Math.max(0, Math.trunc(rawPct)))
    : 0;

  const dueProp = vtodo.getFirstProperty('due');
  let dueAtUtc: number | null = null;
  if (dueProp) {
    const val = dueProp.getFirstValue();
    if (val instanceof ICAL.Time) {
      dueAtUtc = icalTimeToUtcMs(val, extractPropTimezone(dueProp), calendarTz);
    }
  }

  const dtstartProp = vtodo.getFirstProperty('dtstart');
  let dtstartUtc: number | null = null;
  if (dtstartProp) {
    const val = dtstartProp.getFirstValue();
    if (val instanceof ICAL.Time) {
      dtstartUtc = icalTimeToUtcMs(val, extractPropTimezone(dtstartProp), calendarTz);
    }
  }

  const completedProp = vtodo.getFirstProperty('completed');
  let completedAtUtc: number | null = null;
  if (completedProp) {
    const val = completedProp.getFirstValue();
    if (val instanceof ICAL.Time) {
      completedAtUtc = icalTimeToUtcMs(val, extractPropTimezone(completedProp), calendarTz);
    }
  }

  const rawEst = Number(vtodo.getFirstPropertyValue('x-calvora-estimated-minutes') ?? 30);
  const estimatedMinutes =
    Number.isFinite(rawEst) && rawEst >= 5 && rawEst <= 1440 ? Math.trunc(rawEst) : 30;

  const categories: string[] = [];
  for (const catProp of vtodo.getAllProperties('categories')) {
    for (const v of catProp.getValues()) {
      if (typeof v === 'string' && v.trim().length > 0) {
        categories.push(v.trim());
      }
    }
  }

  return {
    uid,
    summary,
    description,
    status,
    priority,
    percentComplete,
    dueAtUtc,
    dtstartUtc,
    completedAtUtc,
    estimatedMinutes,
    categories,
  };
}

export function parseCalendarObject(rawIcs: string, calendarTz = 'UTC'): ParsedCalendarObject {
  const jcal = ICAL.parse(rawIcs);
  const vcalendar = new ICAL.Component(jcal);

  const vevents = vcalendar.getAllSubcomponents('vevent');
  if (vevents.length > 0) {
    const parsedEvents = vevents.map((ve) => parseVEvent(ve, calendarTz));
    const uid = parsedEvents[0]!.uid;
    return {
      uid,
      componentType: 'VEVENT',
      events: parsedEvents,
      todo: null,
    };
  }

  const vtodos = vcalendar.getAllSubcomponents('vtodo');
  if (vtodos.length > 0) {
    const parsedTodo = parseVTodo(vtodos[0]!, calendarTz);
    return {
      uid: parsedTodo.uid,
      componentType: 'VTODO',
      events: [],
      todo: parsedTodo,
    };
  }

  throw new Error('iCalendar object contains neither VEVENT nor VTODO');
}
