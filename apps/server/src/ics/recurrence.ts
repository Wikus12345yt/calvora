import ICAL from 'ical.js';
import type { EventOccurrenceDto, SyncStatus } from '@calvora/shared';
import { readReminders } from './alarms.js';
import {
  extractPropTimezone,
  formatRecurrenceKey,
  formatUtcMsInTimezone,
  icalTimeToUtcMs,
} from './timezones.js';

export interface ExpandEventsParams {
  objectId: string;
  calendarId: string;
  etag: string | null;
  syncStatus: SyncStatus;
  rawIcs: string;
  rangeStartUtcMs: number;
  rangeEndUtcMs: number;
  targetTimezone: string;
  calendarTimezone?: string;
}

const MAX_RECURRENCE_ITERATIONS = 5000;

function getStringProp(comp: ICAL.Component, name: string): string | null {
  const val = comp.getFirstPropertyValue(name);
  if (val === null || val === undefined) return null;
  const s = String(val);
  return s.length > 0 ? s : null;
}

export function getDurationMs(
  vevent: ICAL.Component,
  startVal: ICAL.Time,
  startUtcMs: number,
  tz: string,
): number {
  const dtendProp = vevent.getFirstProperty('dtend');
  if (dtendProp) {
    const endVal = dtendProp.getFirstValue();
    if (endVal instanceof ICAL.Time) {
      const endTz = extractPropTimezone(dtendProp) ?? tz;
      return Math.max(0, icalTimeToUtcMs(endVal, endTz, tz) - startUtcMs);
    }
  }
  const durProp = vevent.getFirstProperty('duration');
  if (durProp) {
    const durVal = durProp.getFirstValue();
    if (durVal instanceof ICAL.Duration) {
      return Math.max(0, durVal.toSeconds() * 1000);
    }
  }
  return startVal.isDate ? 86_400_000 : 0;
}

function collectExdateKeys(vevent: ICAL.Component, fallbackTz: string): Set<string> {
  const set = new Set<string>();
  for (const prop of vevent.getAllProperties('exdate')) {
    const tzid = extractPropTimezone(prop);
    for (const val of prop.getValues()) {
      if (val instanceof ICAL.Time) {
        const utcMs = icalTimeToUtcMs(val, tzid, fallbackTz);
        set.add(formatRecurrenceKey(utcMs, val.isDate));
      }
    }
  }
  return set;
}

function overlapsRange(
  startUtcMs: number,
  endUtcMs: number,
  rangeStartUtcMs: number,
  rangeEndUtcMs: number,
): boolean {
  if (startUtcMs === endUtcMs) {
    return startUtcMs >= rangeStartUtcMs && startUtcMs <= rangeEndUtcMs;
  }
  return startUtcMs < rangeEndUtcMs && endUtcMs > rangeStartUtcMs;
}

export function expandCalendarObjectEvents(params: ExpandEventsParams): EventOccurrenceDto[] {
  const {
    objectId,
    calendarId,
    etag,
    syncStatus,
    rawIcs,
    rangeStartUtcMs,
    rangeEndUtcMs,
    targetTimezone,
    calendarTimezone = 'UTC',
  } = params;

  const jcal = ICAL.parse(rawIcs);
  const vcal = new ICAL.Component(jcal);

  const vevents = vcal.getAllSubcomponents('vevent');
  if (vevents.length === 0) return [];

  const master = vevents.find((ve) => !ve.getFirstProperty('recurrence-id')) ?? vevents[0]!;
  const overrides = vevents.filter((ve) => ve !== master && ve.getFirstProperty('recurrence-id'));

  const masterDtstartProp = master.getFirstProperty('dtstart');
  const masterStartVal = masterDtstartProp?.getFirstValue();
  if (!(masterStartVal instanceof ICAL.Time)) {
    return [];
  }

  const masterTz = extractPropTimezone(masterDtstartProp) ?? calendarTimezone;
  const masterStartUtcMs = icalTimeToUtcMs(masterStartVal, masterTz, calendarTimezone);
  const masterDurationMs = getDurationMs(master, masterStartVal, masterStartUtcMs, masterTz);
  const masterUid = getStringProp(master, 'uid') ?? objectId;
  const rruleProp = master.getFirstProperty('rrule');
  const rruleVal = rruleProp?.getFirstValue();
  const rruleString = rruleVal instanceof ICAL.Recur ? rruleVal.toString() : null;
  const hasRdate = master.getAllProperties('rdate').length > 0;
  const isRecurring = Boolean(rruleString) || hasRdate || overrides.length > 0;

  const overrideMap = new Map<string, ICAL.Component>();
  for (const ov of overrides) {
    const recProp = ov.getFirstProperty('recurrence-id');
    const recVal = recProp?.getFirstValue();
    if (recVal instanceof ICAL.Time) {
      const recTz = extractPropTimezone(recProp) ?? masterTz;
      const recUtcMs = icalTimeToUtcMs(recVal, recTz, masterTz);
      const key = formatRecurrenceKey(recUtcMs, recVal.isDate);
      overrideMap.set(key, ov);
    }
  }

  const occurrences: EventOccurrenceDto[] = [];
  const emittedOverrideKeys = new Set<string>();

  const buildDto = (
    comp: ICAL.Component,
    occStartUtcMs: number,
    occEndUtcMs: number,
    isAllDay: boolean,
    recurrenceId: string | null,
    compTimezone: string | null,
  ): EventOccurrenceDto => {
    const uid = getStringProp(comp, 'uid') ?? masterUid;
    return {
      id: recurrenceId ? `${objectId}::${recurrenceId}` : objectId,
      objectId,
      calendarId,
      uid,
      etag,
      syncStatus,
      summary: getStringProp(comp, 'summary') ?? '',
      description: getStringProp(comp, 'description'),
      location: getStringProp(comp, 'location'),
      status: getStringProp(comp, 'status'),
      isAllDay,
      timezone: compTimezone,
      start: formatUtcMsInTimezone(occStartUtcMs, targetTimezone, isAllDay),
      end: formatUtcMsInTimezone(occEndUtcMs, targetTimezone, isAllDay),
      startUtcMs: occStartUtcMs,
      endUtcMs: occEndUtcMs,
      isRecurring,
      recurrenceId,
      rrule: rruleString,
      linkedTodoUid:
        getStringProp(comp, 'x-calvora-todo-uid') ?? getStringProp(master, 'x-calvora-todo-uid'),
      ...readReminders(comp),
    };
  };

  if (!rruleString && !hasRdate) {
    const endUtcMs = masterStartUtcMs + masterDurationMs;
    if (overlapsRange(masterStartUtcMs, endUtcMs, rangeStartUtcMs, rangeEndUtcMs)) {
      occurrences.push(
        buildDto(
          master,
          masterStartUtcMs,
          endUtcMs,
          masterStartVal.isDate,
          null,
          extractPropTimezone(masterDtstartProp),
        ),
      );
    }
    return occurrences;
  }

  const exdateKeys = collectExdateKeys(master, masterTz);
  const expand = new ICAL.RecurExpansion({
    component: master,
    dtstart: masterStartVal,
  });

  let nextTime: ICAL.Time | null | undefined;
  let guard = 0;

  while (guard < MAX_RECURRENCE_ITERATIONS && (nextTime = expand.next()) != null) {
    guard += 1;
    const occStartUtcMs = icalTimeToUtcMs(nextTime, masterTz, calendarTimezone);

    if (occStartUtcMs > rangeEndUtcMs + 86_400_000) {
      break;
    }

    const recKey = formatRecurrenceKey(occStartUtcMs, nextTime.isDate);

    if (exdateKeys.has(recKey)) {
      continue;
    }

    const overrideComp = overrideMap.get(recKey);
    if (overrideComp) {
      emittedOverrideKeys.add(recKey);
      const ovStartProp = overrideComp.getFirstProperty('dtstart');
      const ovStartVal = ovStartProp?.getFirstValue();
      if (ovStartVal instanceof ICAL.Time) {
        const ovTz = extractPropTimezone(ovStartProp) ?? masterTz;
        const ovStartUtcMs = icalTimeToUtcMs(ovStartVal, ovTz, calendarTimezone);
        const ovDurationMs = getDurationMs(overrideComp, ovStartVal, ovStartUtcMs, ovTz);
        const ovEndUtcMs = ovStartUtcMs + ovDurationMs;
        if (overlapsRange(ovStartUtcMs, ovEndUtcMs, rangeStartUtcMs, rangeEndUtcMs)) {
          occurrences.push(
            buildDto(overrideComp, ovStartUtcMs, ovEndUtcMs, ovStartVal.isDate, recKey, ovTz),
          );
        }
      }
      continue;
    }

    const occEndUtcMs = occStartUtcMs + masterDurationMs;
    if (overlapsRange(occStartUtcMs, occEndUtcMs, rangeStartUtcMs, rangeEndUtcMs)) {
      occurrences.push(
        buildDto(
          master,
          occStartUtcMs,
          occEndUtcMs,
          nextTime.isDate,
          recKey,
          extractPropTimezone(masterDtstartProp),
        ),
      );
    }
  }

  for (const [recKey, overrideComp] of overrideMap.entries()) {
    if (emittedOverrideKeys.has(recKey) || exdateKeys.has(recKey)) continue;
    const ovStartProp = overrideComp.getFirstProperty('dtstart');
    const ovStartVal = ovStartProp?.getFirstValue();
    if (ovStartVal instanceof ICAL.Time) {
      const ovTz = extractPropTimezone(ovStartProp) ?? masterTz;
      const ovStartUtcMs = icalTimeToUtcMs(ovStartVal, ovTz, calendarTimezone);
      const ovDurationMs = getDurationMs(overrideComp, ovStartVal, ovStartUtcMs, ovTz);
      const ovEndUtcMs = ovStartUtcMs + ovDurationMs;
      if (overlapsRange(ovStartUtcMs, ovEndUtcMs, rangeStartUtcMs, rangeEndUtcMs)) {
        occurrences.push(
          buildDto(overrideComp, ovStartUtcMs, ovEndUtcMs, ovStartVal.isDate, recKey, ovTz),
        );
      }
    }
  }

  occurrences.sort((a, b) => a.startUtcMs - b.startUtcMs);
  return occurrences;
}
