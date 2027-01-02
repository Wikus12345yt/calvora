import ICAL from 'ical.js';
import { RECURRENCE_PREVIEW_COUNT, type EventOccurrenceDto, type SyncStatus } from '@calvora/shared';
import { ValidationError } from '../services/errors.js';
import { readReminders } from './alarms.js';
import {
  extractPropTimezone,
  formatRecurrenceKey,
  formatUtcMsInTimezone,
  getWallClockInTimezone,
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
  /** Stop after this many occurrences. */
  limit?: number;
}

export const MAX_RECURRENCE_ITERATIONS = 5000;
const MAX_RULE_CHECKS = 10_000;

/**
 * Without a VTIMEZONE, ical.js compares local start times with a UTC UNTIL as if both were UTC.
 * Expressing UNTIL in the series timezone keeps the last day correct. The component is not saved.
 */
export function alignUntil(rule: ICAL.Recur, start: ICAL.Time, timezone: string): void {
  const until = rule.until;
  if (!until || until.isDate || start.isDate || until.zone !== ICAL.Timezone.utcTimezone ||
      start.zone !== ICAL.Timezone.localTimezone) return;
  const ms = Date.UTC(until.year, until.month - 1, until.day, until.hour, until.minute, until.second);
  rule.until = ICAL.Time.fromData({ ...getWallClockInTimezone(ms, timezone), isDate: false });
}

/**
 * ical.js searches forever for a date that cannot exist (FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30),
 * so such a rule must be refused before it is saved or expanded.
 */
export function assertUsableRule(rule: ICAL.Recur, dtstart: ICAL.Time, timezone: string): void {
  let usable = false;
  try {
    const aligned = rule.clone();
    alignUntil(aligned, dtstart, timezone);
    const iterator = aligned.iterator(dtstart) as ICAL.RecurIterator & { check_contracting_rules(): boolean };
    const check = iterator.check_contracting_rules.bind(iterator);
    let checks = 0;
    iterator.check_contracting_rules = () => {
      if (++checks > MAX_RULE_CHECKS) throw new Error('No occurrences found');
      return check();
    };
    usable = Boolean(iterator.next());
    for (let i = 0; i < RECURRENCE_PREVIEW_COUNT && iterator.next(); i += 1);
  } catch {
    usable = false;
  }
  if (!usable) throw new ValidationError('This recurrence rule is invalid or never occurs.');
}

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
    limit = Infinity,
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
  if (rruleVal instanceof ICAL.Recur) alignUntil(rruleVal, masterStartVal, masterTz);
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

  const series = isRecurring ? {
    startUtcMs: masterStartUtcMs,
    endUtcMs: masterStartUtcMs + masterDurationMs,
    isAllDay: masterStartVal.isDate,
    timezone: extractPropTimezone(masterDtstartProp),
  } : undefined;
  const masterText = {
    summary: getStringProp(master, 'summary') ?? '',
    description: getStringProp(master, 'description'),
    location: getStringProp(master, 'location'),
    reminderMinutes: readReminders(master).reminderMinutes,
  };

  let remainingCount: number | undefined;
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
      ...(series && { series: {
        ...series, ...(comp !== master && masterText), ...(remainingCount !== undefined && { remainingCount }),
      } }),
    };
  };

  // A rule stored by another client may never occur. Show its first date instead of searching forever.
  if (rruleVal instanceof ICAL.Recur) {
    try {
      assertUsableRule(rruleVal, masterStartVal, masterTz);
    } catch {
      master.removeProperty('rrule');
    }
  }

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

  // ical.js leaves DTSTART out of a series that consists of RDATE only.
  if (!rruleString && !master.getAllProperties('rdate').some((prop) => prop.getValues().some((value) =>
    value instanceof ICAL.Time && icalTimeToUtcMs(value, extractPropTimezone(prop), masterTz) === masterStartUtcMs))) {
    const first = new ICAL.Property('rdate');
    first.setValue(masterStartVal.clone());
    master.addProperty(first);
  }

  const countedRule = master.getFirstPropertyValue('rrule');
  const counter = countedRule instanceof ICAL.Recur && countedRule.count
    ? { left: countedRule.count, dates: countedRule.iterator(masterStartVal), next: null as ICAL.Time | null } : null;
  if (counter) counter.next = counter.dates.next();

  const exdateKeys = collectExdateKeys(master, masterTz);
  const expand = new ICAL.RecurExpansion({
    component: master,
    dtstart: masterStartVal,
  });

  let nextTime: ICAL.Time | null | undefined;
  let guard = 0;

  while (occurrences.length < limit && guard < MAX_RECURRENCE_ITERATIONS && (nextTime = expand.next()) != null) {
    guard += 1;
    // An RDATE in UTC keeps its own zone in a series with a local start.
    const occStartUtcMs = icalTimeToUtcMs(nextTime,
      nextTime.zone === ICAL.Timezone.utcTimezone ? 'UTC' : masterTz, calendarTimezone);

    if (occStartUtcMs > rangeEndUtcMs + 86_400_000) {
      break;
    }

    const recKey = formatRecurrenceKey(occStartUtcMs, nextTime.isDate);
    while (counter?.next && counter.next.compare(nextTime) < 0) {
      counter.next = counter.dates.next();
      counter.left -= 1;
    }
    remainingCount = counter?.next?.compare(nextTime) === 0 ? counter.left : undefined;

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

  remainingCount = undefined;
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
  return occurrences.slice(0, limit);
}
