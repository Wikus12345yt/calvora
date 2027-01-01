import ICAL from 'ical.js';
import type { EventStatus, RecurrenceEditScope, TodoStatus } from '@calvora/shared';
import { setReminders } from './alarms.js';
import {
  createUtcNowIcalTime,
  extractPropTimezone,
  formatRecurrenceKey,
  icalTimeToUtcMs,
  parseIsoToUtcMs,
  setIcalDateProperty,
} from './timezones.js';

const PRODID = '-//Calvora//CalDAV Client//EN';

export interface CreateEventIcsInput {
  uid: string;
  summary: string;
  start: string;
  end: string;
  isAllDay: boolean;
  timezone: string;
  description?: string | null;
  location?: string | null;
  status?: EventStatus;
  rrule?: string | null;
  linkedTodoUid?: string | null;
  reminderMinutes?: number[];
  nowMs?: number;
}

export interface MutateEventIcsPatch {
  scope?: RecurrenceEditScope;
  recurrenceId?: string | null;
  summary?: string;
  start?: string;
  end?: string;
  isAllDay?: boolean;
  timezone?: string;
  description?: string | null;
  location?: string | null;
  status?: EventStatus | null;
  reminderMinutes?: number[];
  rrule?: string | null;
  nowMs?: number;
}

export interface CreateTodoIcsInput {
  uid: string;
  summary: string;
  description?: string | null;
  status?: TodoStatus;
  priority?: number;
  due?: string | null;
  estimatedMinutes?: number;
  categories?: string[];
  nowMs?: number;
}

export interface MutateTodoIcsPatch {
  summary?: string;
  description?: string | null;
  status?: TodoStatus;
  priority?: number;
  percentComplete?: number;
  due?: string | null;
  estimatedMinutes?: number;
  categories?: string[];
  nowMs?: number;
}

function setOptionalTextProp(
  comp: ICAL.Component,
  name: string,
  value: string | null | undefined,
): void {
  if (value === undefined) return;
  comp.removeAllProperties(name);
  if (value !== null && value.length > 0) {
    comp.updatePropertyWithValue(name, value);
  }
}

function bumpAuditMetadata(comp: ICAL.Component, nowMs: number): void {
  const now = createUtcNowIcalTime(nowMs);
  comp.updatePropertyWithValue('dtstamp', now);
  comp.updatePropertyWithValue('last-modified', now);
  const currentSeq = Number(comp.getFirstPropertyValue('sequence') ?? 0);
  const nextSeq = Number.isFinite(currentSeq) ? Math.trunc(currentSeq) + 1 : 1;
  comp.updatePropertyWithValue('sequence', nextSeq);
}

function normalizeRruleValue(raw: string): ICAL.Recur {
  const cleaned = raw.trim().replace(/^RRULE:/i, '');
  return ICAL.Recur.fromString(cleaned);
}

export function createEventIcs(input: CreateEventIcsInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const now = createUtcNowIcalTime(nowMs);
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  vcal.updatePropertyWithValue('version', '2.0');
  vcal.updatePropertyWithValue('prodid', PRODID);
  vcal.updatePropertyWithValue('calscale', 'GREGORIAN');

  const vevent = new ICAL.Component('vevent');
  vevent.updatePropertyWithValue('uid', input.uid);
  vevent.updatePropertyWithValue('dtstamp', now);
  vevent.updatePropertyWithValue('created', now);
  vevent.updatePropertyWithValue('last-modified', now);
  vevent.updatePropertyWithValue('sequence', 0);
  vevent.updatePropertyWithValue('summary', input.summary);

  const startUtcMs = parseIsoToUtcMs(input.start, input.timezone);
  const endUtcMs = parseIsoToUtcMs(input.end, input.timezone);
  if (endUtcMs < startUtcMs) {
    throw new Error('Event end time must be on or after start time');
  }

  setIcalDateProperty(vevent, 'dtstart', startUtcMs, {
    isAllDay: input.isAllDay,
    timezone: input.timezone,
  });
  setIcalDateProperty(vevent, 'dtend', endUtcMs, {
    isAllDay: input.isAllDay,
    timezone: input.timezone,
  });

  setOptionalTextProp(vevent, 'description', input.description);
  setOptionalTextProp(vevent, 'location', input.location);
  if (input.status) {
    vevent.updatePropertyWithValue('status', input.status);
  }
  if (input.rrule) {
    vevent.updatePropertyWithValue('rrule', normalizeRruleValue(input.rrule));
  }
  if (input.linkedTodoUid) {
    vevent.updatePropertyWithValue('x-calvora-todo-uid', input.linkedTodoUid);
  }
  if (input.reminderMinutes) setReminders(vevent, input.reminderMinutes);

  vcal.addSubcomponent(vevent);
  return vcal.toString();
}

function findMasterVEvent(vcal: ICAL.Component): ICAL.Component {
  const vevents = vcal.getAllSubcomponents('vevent');
  const master = vevents.find((ve) => !ve.getFirstProperty('recurrence-id'));
  if (!master) {
    throw new Error('iCalendar resource has no master VEVENT');
  }
  return master;
}

function findOverrideVEvent(
  vcal: ICAL.Component,
  targetKey: string,
  fallbackTz: string,
): ICAL.Component | undefined {
  const vevents = vcal.getAllSubcomponents('vevent');
  for (const ve of vevents) {
    const recProp = ve.getFirstProperty('recurrence-id');
    if (!recProp) continue;
    const val = recProp.getFirstValue();
    if (val instanceof ICAL.Time) {
      const utcMs = icalTimeToUtcMs(val, extractPropTimezone(recProp), fallbackTz);
      if (formatRecurrenceKey(utcMs, val.isDate) === targetKey) {
        return ve;
      }
    }
  }
  return undefined;
}

function applyEventFields(
  target: ICAL.Component,
  patch: MutateEventIcsPatch,
  fallbackTz: string,
): void {
  if (patch.summary !== undefined) {
    target.updatePropertyWithValue('summary', patch.summary);
  }
  setOptionalTextProp(target, 'description', patch.description);
  setOptionalTextProp(target, 'location', patch.location);
  if (patch.reminderMinutes !== undefined) setReminders(target, patch.reminderMinutes);
  if (patch.status !== undefined) {
    target.removeAllProperties('status');
    if (patch.status !== null) {
      target.updatePropertyWithValue('status', patch.status);
    }
  }

  const existingDtstartProp = target.getFirstProperty('dtstart');
  const existingStartVal = existingDtstartProp?.getFirstValue();
  const existingIsAllDay = existingStartVal instanceof ICAL.Time ? existingStartVal.isDate : false;
  const existingTz = extractPropTimezone(existingDtstartProp) ?? fallbackTz;

  const nextIsAllDay = patch.isAllDay ?? existingIsAllDay;
  const nextTz = patch.timezone ?? existingTz;

  if (patch.start !== undefined) {
    const startUtcMs = parseIsoToUtcMs(patch.start, nextTz);
    setIcalDateProperty(target, 'dtstart', startUtcMs, {
      isAllDay: nextIsAllDay,
      timezone: nextTz,
    });
  }
  if (patch.end !== undefined) {
    const endUtcMs = parseIsoToUtcMs(patch.end, nextTz);
    target.removeAllProperties('duration');
    setIcalDateProperty(target, 'dtend', endUtcMs, {
      isAllDay: nextIsAllDay,
      timezone: nextTz,
    });
  }

  if (patch.rrule !== undefined && !target.getFirstProperty('recurrence-id')) {
    target.removeAllProperties('rrule');
    if (patch.rrule !== null && patch.rrule.trim().length > 0) {
      target.updatePropertyWithValue('rrule', normalizeRruleValue(patch.rrule));
    }
  }
}

export function mutateEventIcs(rawIcs: string, patch: MutateEventIcsPatch): string {
  const jcal = ICAL.parse(rawIcs);
  const vcal = new ICAL.Component(jcal);

  const master = findMasterVEvent(vcal);
  const masterDtstart = master.getFirstProperty('dtstart');
  const masterStartVal = masterDtstart?.getFirstValue();
  const masterIsAllDay = masterStartVal instanceof ICAL.Time ? masterStartVal.isDate : false;
  const masterTz = extractPropTimezone(masterDtstart) ?? 'UTC';
  const nowMs = patch.nowMs ?? Date.now();

  if (patch.scope === 'this') {
    if (!patch.recurrenceId) {
      throw new Error('recurrenceId is required when editing a single recurrence occurrence');
    }
    const recUtcMs = parseIsoToUtcMs(patch.recurrenceId, masterTz);
    const targetKey = formatRecurrenceKey(recUtcMs, masterIsAllDay);

    let override = findOverrideVEvent(vcal, targetKey, masterTz);
    if (!override) {
      override = new ICAL.Component(structuredClone(master.jCal));
      override.removeAllProperties('rrule');
      override.removeAllProperties('exdate');
      override.removeAllProperties('rdate');
      setIcalDateProperty(override, 'recurrence-id', recUtcMs, {
        isAllDay: masterIsAllDay,
        timezone: masterTz,
      });

      if (masterStartVal instanceof ICAL.Time) {
        const masterStartUtc = icalTimeToUtcMs(masterStartVal, masterTz, masterTz);
        const dtendProp = master.getFirstProperty('dtend');
        const masterEndVal = dtendProp?.getFirstValue();
        const durationMs =
          masterEndVal instanceof ICAL.Time
            ? Math.max(
                0,
                icalTimeToUtcMs(masterEndVal, extractPropTimezone(dtendProp) ?? masterTz, masterTz) -
                  masterStartUtc,
              )
            : masterIsAllDay
              ? 86_400_000
              : 0;
        setIcalDateProperty(override, 'dtstart', recUtcMs, {
          isAllDay: masterIsAllDay,
          timezone: masterTz,
        });
        setIcalDateProperty(override, 'dtend', recUtcMs + durationMs, {
          isAllDay: masterIsAllDay,
          timezone: masterTz,
        });
      }
      vcal.addSubcomponent(override);
    }

    applyEventFields(override, patch, masterTz);
    bumpAuditMetadata(override, nowMs);
    return vcal.toString();
  }

  applyEventFields(master, patch, masterTz);
  bumpAuditMetadata(master, nowMs);
  return vcal.toString();
}

export function excludeOccurrenceIcs(
  rawIcs: string,
  recurrenceId: string,
  nowMs = Date.now(),
): string {
  const jcal = ICAL.parse(rawIcs);
  const vcal = new ICAL.Component(jcal);

  const master = findMasterVEvent(vcal);
  const masterDtstart = master.getFirstProperty('dtstart');
  const masterStartVal = masterDtstart?.getFirstValue();
  const masterIsAllDay = masterStartVal instanceof ICAL.Time ? masterStartVal.isDate : false;
  const masterTz = extractPropTimezone(masterDtstart) ?? 'UTC';

  const recUtcMs = parseIsoToUtcMs(recurrenceId, masterTz);
  const targetKey = formatRecurrenceKey(recUtcMs, masterIsAllDay);

  const existingOverride = findOverrideVEvent(vcal, targetKey, masterTz);
  if (existingOverride) {
    vcal.removeSubcomponent(existingOverride);
  }

  const alreadyExcluded = master.getAllProperties('exdate').some((prop) => {
    const propTz = extractPropTimezone(prop) ?? masterTz;
    return prop.getValues().some((v) => {
      if (!(v instanceof ICAL.Time)) return false;
      const ms = icalTimeToUtcMs(v, propTz, masterTz);
      return formatRecurrenceKey(ms, v.isDate) === targetKey;
    });
  });

  if (!alreadyExcluded) {
    const tempComp = new ICAL.Component('vevent');
    setIcalDateProperty(tempComp, 'exdate', recUtcMs, {
      isAllDay: masterIsAllDay,
      timezone: masterTz,
    });
    const exdateProp = tempComp.getFirstProperty('exdate');
    if (exdateProp) {
      master.addProperty(exdateProp);
    }
  }

  bumpAuditMetadata(master, nowMs);
  return vcal.toString();
}

export function createTodoIcs(input: CreateTodoIcsInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const now = createUtcNowIcalTime(nowMs);
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  vcal.updatePropertyWithValue('version', '2.0');
  vcal.updatePropertyWithValue('prodid', PRODID);

  const vtodo = new ICAL.Component('vtodo');
  vtodo.updatePropertyWithValue('uid', input.uid);
  vtodo.updatePropertyWithValue('dtstamp', now);
  vtodo.updatePropertyWithValue('created', now);
  vtodo.updatePropertyWithValue('last-modified', now);
  vtodo.updatePropertyWithValue('sequence', 0);
  vtodo.updatePropertyWithValue('summary', input.summary);

  const status = input.status ?? 'NEEDS-ACTION';
  vtodo.updatePropertyWithValue('status', status);
  if (input.priority !== undefined) {
    vtodo.updatePropertyWithValue('priority', input.priority);
  }
  vtodo.updatePropertyWithValue('percent-complete', status === 'COMPLETED' ? 100 : 0);
  if (status === 'COMPLETED') {
    vtodo.updatePropertyWithValue('completed', now);
  }

  setOptionalTextProp(vtodo, 'description', input.description);
  if (input.due) {
    const dueUtcMs = parseIsoToUtcMs(input.due, 'UTC');
    setIcalDateProperty(vtodo, 'due', dueUtcMs, { isAllDay: false, timezone: 'UTC' });
  }
  if (input.estimatedMinutes !== undefined) {
    vtodo.updatePropertyWithValue('x-calvora-estimated-minutes', String(input.estimatedMinutes));
  }
  if (input.categories && input.categories.length > 0) {
    const catProp = new ICAL.Property('categories');
    catProp.setValues(input.categories);
    vtodo.addProperty(catProp);
  }

  vcal.addSubcomponent(vtodo);
  return vcal.toString();
}

export function mutateTodoIcs(rawIcs: string, patch: MutateTodoIcsPatch): string {
  const jcal = ICAL.parse(rawIcs);
  const vcal = new ICAL.Component(jcal);

  const vtodo = vcal.getFirstSubcomponent('vtodo');
  if (!vtodo) {
    throw new Error('iCalendar resource has no VTODO component');
  }

  const nowMs = patch.nowMs ?? Date.now();
  const now = createUtcNowIcalTime(nowMs);

  if (patch.summary !== undefined) {
    vtodo.updatePropertyWithValue('summary', patch.summary);
  }
  setOptionalTextProp(vtodo, 'description', patch.description);
  if (patch.priority !== undefined) {
    vtodo.updatePropertyWithValue('priority', patch.priority);
  }
  if (patch.status !== undefined) {
    vtodo.updatePropertyWithValue('status', patch.status);
    if (patch.status === 'COMPLETED') {
      vtodo.updatePropertyWithValue('completed', now);
      if (patch.percentComplete === undefined) {
        vtodo.updatePropertyWithValue('percent-complete', 100);
      }
    } else {
      vtodo.removeAllProperties('completed');
      if (patch.percentComplete === undefined && patch.status === 'NEEDS-ACTION') {
        vtodo.updatePropertyWithValue('percent-complete', 0);
      }
    }
  }
  if (patch.percentComplete !== undefined) {
    vtodo.updatePropertyWithValue('percent-complete', patch.percentComplete);
  }
  if (patch.due !== undefined) {
    vtodo.removeAllProperties('due');
    if (patch.due !== null) {
      const dueUtcMs = parseIsoToUtcMs(patch.due, 'UTC');
      setIcalDateProperty(vtodo, 'due', dueUtcMs, { isAllDay: false, timezone: 'UTC' });
    }
  }
  if (patch.estimatedMinutes !== undefined) {
    vtodo.updatePropertyWithValue('x-calvora-estimated-minutes', String(patch.estimatedMinutes));
  }
  if (patch.categories !== undefined) {
    vtodo.removeAllProperties('categories');
    if (patch.categories.length > 0) {
      const catProp = new ICAL.Property('categories');
      catProp.setValues(patch.categories);
      vtodo.addProperty(catProp);
    }
  }

  bumpAuditMetadata(vtodo, nowMs);
  return vcal.toString();
}
