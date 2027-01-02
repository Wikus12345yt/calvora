import ICAL from 'ical.js';
import { AppError, ValidationError } from '../services/errors.js';
import { bumpAuditMetadata, mutateEventIcs, type MutateEventIcsPatch } from './mutator.js';
import { parseCalendarObject } from './parser.js';
import { alignUntil, assertUsableRule, getDurationMs, MAX_RECURRENCE_ITERATIONS } from './recurrence.js';
import {
  createUtcNowIcalTime,
  extractPropTimezone,
  formatRecurrenceKey,
  getWallClockInTimezone,
  icalTimeToUtcMs,
  isValidIanaTimezone,
  parseIsoToUtcMs,
  zonedWallClockToUtcMs,
} from './timezones.js';

const SPLIT_ERRORS = {
  SPLIT_NOT_SYNCED: [409, 'This series has unsynchronized changes or a conflict. Resolve it first.'],
  SPLIT_MEETING: [400, 'A meeting with participants cannot be split, because the server could send cancellations or new invitations.'],
  SPLIT_UNSUPPORTED: [400, 'This series cannot be split safely here. Change a single event or the entire series.'],
  SPLIT_RULE_MISMATCH: [400, 'The new dates do not match the recurrence rule. Change the rule as well.'],
  SPLIT_NOT_FOUND: [404, 'This event is no longer part of the series. Synchronize and try again.'],
  SPLIT_CHANGED: [409, 'The series changed on the server. Nothing was saved. Synchronize and try again.'],
  SPLIT_REFUSED: [502, 'The server did not accept the change. The series was left as it was.'],
  SPLIT_UNCONFIRMED: [502, 'The new series could not be confirmed. The original series was not changed, but a copy may also exist.'],
  SPLIT_PARTIAL: [502, 'The new series was created, but shortening the original could not be confirmed. Events may appear twice. Check both series before trying again.'],
} as const;

export function splitError(code: keyof typeof SPLIT_ERRORS): AppError {
  const [status, message] = SPLIT_ERRORS[code];
  return new AppError(status, code, message);
}

const RULE_PARTS = new Set(['freq', 'count', 'interval', 'until', 'wkst', 'bysecond', 'byminute', 'byhour', 'byday',
  'bymonthday', 'byyearday', 'byweekno', 'bymonth', 'bysetpos']);
const VERIFIED_OCCURRENCES = 200;

interface Slot {
  ms: number;
  time: ICAL.Time;
  prop?: ICAL.Property;
}

const firstTime = (prop: ICAL.Property | null): ICAL.Time | null => {
  const value = prop?.getFirstValue();
  return value instanceof ICAL.Time ? value : null;
};
const dayOf = (time: ICAL.Time) => formatRecurrenceKey(Date.UTC(time.year, time.month - 1, time.day), true);
const wallMs = (t: Pick<ICAL.Time, 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second'>) =>
  Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);

function wallTime(ms: number, isDate = false): ICAL.Time {
  const d = new Date(ms);
  return ICAL.Time.fromData({
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    ...(isDate ? {} : { hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() }), isDate,
  });
}

const findMaster = (vcal: ICAL.Component) =>
  vcal.getAllSubcomponents('vevent').find((event) => !event.getFirstProperty('recurrence-id'));

/** One iCalendar resource, read the same way as the expansion shown to the user. */
class SeriesReader {
  readonly vcal: ICAL.Component;
  readonly master: ICAL.Component;
  readonly start: ICAL.Time;
  readonly startProp: ICAL.Property;
  readonly timezone: string;

  constructor(rawIcs: string, private readonly calendarTimezone: string) {
    this.vcal = ICAL.Component.fromString(rawIcs);
    const master = findMaster(this.vcal);
    const startProp = master?.getFirstProperty('dtstart') ?? null;
    const start = firstTime(startProp);
    if (!master || !startProp || !start) throw splitError('SPLIT_UNSUPPORTED');
    this.master = master;
    this.startProp = startProp;
    this.start = start;
    this.timezone = extractPropTimezone(startProp) ?? calendarTimezone;
  }

  toMs(time: ICAL.Time, prop: ICAL.Property | null): number {
    return icalTimeToUtcMs(time, extractPropTimezone(prop) ?? this.timezone, this.calendarTimezone);
  }

  /** Local time of an instant in the series timezone, including one defined only by its VTIMEZONE. */
  toWall(ms: number): number {
    const { zone } = this.start;
    if (!isValidIanaTimezone(this.timezone) && zone?.tzid === this.timezone) {
      return wallMs(ICAL.Time.fromJSDate(new Date(ms), true).convertToZone(zone));
    }
    return wallMs(getWallClockInTimezone(ms, isValidIanaTimezone(this.timezone) ? this.timezone : this.calendarTimezone));
  }

  get rule(): ICAL.Recur | null {
    const value = this.master.getFirstPropertyValue('rrule');
    return value instanceof ICAL.Recur ? value : null;
  }

  /** Dates of the rule alone. EXDATE and overrides do not matter, because COUNT includes them. */
  *ruleSlots(endless = false): Generator<Slot> {
    const rule = this.rule?.clone();
    if (!rule) return;
    if (endless) {
      rule.count = null;
      rule.until = null;
    }
    assertUsableRule(rule, this.start, this.timezone);
    alignUntil(rule, this.start, this.timezone);
    const iterator = rule.iterator(this.start);
    for (let i = 0, next = iterator.next(); next && i < MAX_RECURRENCE_ITERATIONS; i += 1, next = iterator.next()) {
      const time = next.clone();
      yield { ms: icalTimeToUtcMs(time, this.timezone, this.calendarTimezone), time };
    }
  }

  slotsOf(name: 'rdate' | 'exdate'): Slot[] {
    return this.master.getAllProperties(name).flatMap((prop) => prop.getValues()
      .filter((value): value is ICAL.Time => value instanceof ICAL.Time)
      .map((time) => ({ ms: this.toMs(time, prop), time, prop })));
  }

  get overrides(): Array<{ ms: number; event: ICAL.Component }> {
    return this.vcal.getAllSubcomponents('vevent').flatMap((event) => {
      const prop = event.getFirstProperty('recurrence-id');
      const time = firstTime(prop);
      return prop && time ? [{ ms: this.toMs(time, prop), event }] : [];
    });
  }
}

/** Everything whose meaning in either half would have to be guessed. */
function assertSplittable({ vcal, master, start }: SeriesReader): void {
  const rules = master.getAllProperties('rrule');
  const parts = rules.flatMap((prop) => Object.keys((prop.toJSON() as unknown[])[3] as object));
  const rule = rules[0]?.getFirstValue();
  const times = (prop: ICAL.Property) => prop.getValues().every((v) => v instanceof ICAL.Time && v.isDate === start.isDate);
  if (
    rules.length > 1 || master.getFirstProperty('exrule') ||
    parts.some((part) => !RULE_PARTS.has(part.toLowerCase())) ||
    (rule instanceof ICAL.Recur && ((rule.count && rule.until) || /^(SECOND|MINUTE|HOUR)LY$/.test(rule.freq))) ||
    // An RDATE period has its own duration.
    !master.getAllProperties('rdate').every(times) ||
    vcal.getAllSubcomponents('vevent').some((event) => {
      const prop = event.getFirstProperty('recurrence-id');
      // RANGE=THISANDFUTURE changes events on both sides.
      return event !== master && (!prop || prop.getParameter('range') || !times(prop));
    })
  ) throw splitError('SPLIT_UNSUPPORTED');
}

/** Write an instant in the form a property already has: date, UTC, local or with TZID. */
function setInstant(prop: ICAL.Property, ms: number, calendarTimezone: string): void {
  const old = prop.getFirstValue();
  const tzid = extractPropTimezone(prop);
  if (!(old instanceof ICAL.Time)) return;
  if (old.isDate) prop.setValue(wallTime(ms, true));
  else if (old.zone === ICAL.Timezone.utcTimezone) prop.setValue(ICAL.Time.fromJSDate(new Date(ms), true));
  else if (tzid && !isValidIanaTimezone(tzid) && old.zone?.tzid === tzid) {
    prop.setValue(ICAL.Time.fromJSDate(new Date(ms), true).convertToZone(old.zone));
  } else prop.setValue(wallTime(wallMs(getWallClockInTimezone(ms, isValidIanaTimezone(tzid) ? tzid : calendarTimezone))));
}

function keepDates(component: ICAL.Component, name: 'rdate' | 'exdate', keep: (time: ICAL.Time, prop: ICAL.Property) => boolean) {
  for (const prop of component.getAllProperties(name)) {
    const values = prop.getValues();
    const kept = values.filter((value) => !(value instanceof ICAL.Time) || keep(value, prop));
    if (kept.length === 0) component.removeProperty(prop);
    else if (kept.length < values.length) prop.setValues(kept);
  }
}

/** Without RRULE and RDATE an event is not a series, and its exceptions would be ignored. */
function keepRecurring({ master, overrides }: SeriesReader): void {
  if (!master.getFirstProperty('rrule') && !master.getFirstProperty('rdate') &&
      (overrides.length || master.getFirstProperty('exdate'))) {
    master.updatePropertyWithValue('rrule', ICAL.Recur.fromString('FREQ=DAILY;COUNT=1'));
  }
}

const pattern = (rule: ICAL.Recur) => JSON.stringify(Object.entries(rule.toJSON())
  .filter(([key]) => key !== 'count' && key !== 'until')
  .map(([key, value]) => [key, [value].flat().map(String).sort()]).sort());

/** Exceptions that refer to a date of the series, or null when its first date does not follow the rule. */
function matchingExceptions(series: SeriesReader): number | null {
  const exceptions = [...series.slotsOf('exdate'), ...series.overrides].map((item) => item.ms);
  const last = Math.max(series.toMs(series.start, series.startProp), ...exceptions);
  const dates = new Set(series.slotsOf('rdate').map((slot) => slot.ms));
  let first = true;
  for (const slot of series.ruleSlots(true)) {
    if (first && slot.ms !== series.toMs(series.start, series.startProp)) return null;
    first = false;
    if (slot.ms > last) break;
    dates.add(slot.ms);
  }
  return exceptions.filter((ms) => dates.has(ms)).length;
}

/** UNTIL follows a moved start, so that the same occurrences remain included. */
function shiftUntil(before: SeriesReader, after: SeriesReader): void {
  const rule = after.rule;
  const until = rule?.until;
  const moved = wallMs(after.start) - wallMs(before.start);
  if (!rule || !until || (!moved && before.timezone === after.timezone && before.start.isDate === after.start.isDate)) return;
  if (until.isDate !== before.start.isDate) throw splitError('SPLIT_UNSUPPORTED');
  const wall = moved + (until.zone === ICAL.Timezone.utcTimezone ? before.toWall(wallMs(until)) : wallMs(until));
  const local = wallTime(wall, after.start.isDate);
  const next = rule.clone();
  next.until = after.start.isDate || !extractPropTimezone(after.startProp) ? local
    : ICAL.Time.fromJSDate(new Date(zonedWallClockToUtcMs(local, after.timezone)), true);
  after.master.getFirstProperty('rrule')!.setValue(next);
}

/** What a saved copy must still contain. Servers may reorder or normalize the rest. */
export function seriesContent(rawIcs: string, calendarTimezone: string): string {
  const series = new SeriesReader(rawIcs, calendarTimezone);
  return JSON.stringify([parseCalendarObject(rawIcs, calendarTimezone).events,
    series.slotsOf('rdate').map((slot) => slot.ms).sort((a, b) => a - b)]);
}

/** A series seen from one selected occurrence. Nothing is changed in place. */
export class SeriesCut {
  /** The selected occurrence is the first one, so the whole series is meant. */
  readonly isFirst: boolean;
  /** No earlier occurrence is visible; also true when all earlier ones were deleted. */
  readonly isWhole: boolean;
  private readonly cutMs: number;
  private readonly selected: Slot | undefined;
  private readonly onRule: boolean = false;
  private readonly earlier: Slot[] = [];
  private readonly later: number[] = [];

  constructor(private readonly rawIcs: string, recurrenceId: string, private readonly calendarTimezone: string) {
    const series = new SeriesReader(rawIcs, calendarTimezone);
    const { start, startProp } = series;
    this.cutMs = parseIsoToUtcMs(recurrenceId, series.timezone);
    if (start.isDate) this.cutMs -= this.cutMs % 86_400_000;
    const isEarlier = (item: { ms: number }) => item.ms < this.cutMs;
    const startMs = series.toMs(start, startProp);
    const rdates = series.slotsOf('rdate');
    const outside = [...rdates, ...series.overrides];
    if (startMs === this.cutMs && !outside.some(isEarlier)) {
      this.isFirst = true;
      this.isWhole = true;
      return;
    }

    assertSplittable(series);
    for (const slot of series.ruleSlots()) {
      if (slot.ms < this.cutMs) this.earlier.push(slot);
      else if (slot.ms === this.cutMs) {
        this.selected = slot;
        this.onRule = true;
      } else if (this.later.push(slot.ms) >= VERIFIED_OCCURRENCES) break;
    }
    const first: Slot[] = series.rule ? [] : [{ ms: startMs, time: start, prop: startProp }];
    this.selected ??= [...rdates, ...first].find((slot) => slot.ms === this.cutMs);

    const excluded = new Set(series.slotsOf('exdate').map(({ ms, time }) => formatRecurrenceKey(ms, time.isDate)));
    // A date-only EXDATE removes every occurrence of that day.
    const isExcluded = ({ ms, time }: Slot) =>
      excluded.has(formatRecurrenceKey(ms, start.isDate)) || excluded.has(dayOf(time));
    const isOverride = series.overrides.some((item) => item.ms === this.cutMs);
    if ((!this.selected && !isOverride) || (this.selected && isExcluded(this.selected))) throw splitError('SPLIT_NOT_FOUND');

    const before = [...this.earlier, ...rdates.filter(isEarlier), ...first.filter(isEarlier)];
    const overridesBefore = series.overrides.filter(isEarlier);
    this.isFirst = before.length + overridesBefore.length === 0;
    this.isWhole = !before.some((slot) => !isExcluded(slot)) &&
      !overridesBefore.some(({ ms }) => !excluded.has(formatRecurrenceKey(ms, start.isDate)));
  }

  /** Split the exceptions; what belongs to one half must not remain in the other. */
  private half(tail: boolean): SeriesReader {
    const series = new SeriesReader(this.rawIcs, this.calendarTimezone);
    const mine = (ms: number) => (ms >= this.cutMs) === tail;
    const cutDay = dayOf(wallTime(series.start.isDate ? this.cutMs : series.toWall(this.cutMs)));
    keepDates(series.master, 'rdate', (time, prop) => mine(series.toMs(time, prop)));
    keepDates(series.master, 'exdate', (time, prop) => time.isDate === series.start.isDate
      ? mine(series.toMs(time, prop))
      : dayOf(time) === cutDay || (dayOf(time) > cutDay) === tail);
    for (const { ms, event } of series.overrides) if (!mine(ms)) series.vcal.removeSubcomponent(event);
    return series;
  }

  /** The series up to, but without, the selected occurrence. */
  end(nowMs = Date.now()): string {
    const series = this.half(false);
    const rule = series.rule?.clone();
    if (rule) {
      const last = this.earlier.at(-1);
      if (!last) throw splitError('SPLIT_UNSUPPORTED');
      if (rule.count) {
        this.assertCountable(series);
        rule.count = this.earlier.length;
      } else {
        // The last occurrence itself is the one end that no clock change can move.
        rule.until = series.start.isDate || !extractPropTimezone(series.startProp) ? last.time
          : ICAL.Time.fromJSDate(new Date(last.ms), true);
      }
      series.master.getFirstProperty('rrule')!.setValue(rule);
    }
    keepRecurring(series);
    bumpAuditMetadata(series.master, nowMs);
    const ics = series.vcal.toString();
    if (rule) this.verify(ics, this.earlier.map((slot) => slot.ms), false);
    return ics;
  }

  /** The selected occurrence and all later ones, changed like an entire series. */
  continue(uid: string, patch: MutateEventIcsPatch, nowMs = Date.now()): string {
    const series = this.half(true);
    const { master, vcal } = series;
    const rule = series.rule?.clone();
    if (!this.selected || (rule && !this.onRule)) throw splitError('SPLIT_UNSUPPORTED');

    const durationMs = getDurationMs(master, series.start, series.toMs(series.start, series.startProp), series.timezone);
    const { time, prop } = this.selected;
    if (prop && prop.name === 'rdate') {
      const tzid = prop.getParameter('tzid');
      if (typeof tzid === 'string') series.startProp.setParameter('tzid', tzid);
      else series.startProp.removeParameter('tzid');
    }
    series.startProp.setValue(time.clone());
    const end = master.getFirstProperty('dtend');
    if (end) setInstant(end, this.cutMs + durationMs, this.calendarTimezone);
    if (rule?.count) {
      this.assertCountable(series);
      rule.count -= this.earlier.length;
      master.getFirstProperty('rrule')!.setValue(rule);
    }
    // The first event of a rule is not repeated as RDATE.
    if (rule) keepDates(master, 'rdate', (value, rdate) => series.toMs(value, rdate) !== this.cutMs);
    keepRecurring(series);

    if (uid !== master.getFirstPropertyValue('uid')) {
      for (const event of vcal.getAllSubcomponents('vevent')) {
        event.updatePropertyWithValue('uid', uid);
        event.updatePropertyWithValue('sequence', 0);
      }
      master.updatePropertyWithValue('created', createUtcNowIcalTime(nowMs));
    }
    const ics = vcal.toString();
    if (rule) this.verify(ics, [this.cutMs, ...this.later], true);
    return this.change(ics, { ...patch, nowMs });
  }

  private change(ics: string, patch: MutateEventIcsPatch): string {
    const before = new SeriesReader(ics, this.calendarTimezone);
    const override = before.overrides.find((item) => item.ms === this.cutMs)?.event;
    let changed: string;
    if (patch.rrule !== undefined && !patch.rrule?.trim()) {
      // Repetition ends here: one plain event remains, as the user sees it.
      const only = override ?? before.master;
      for (const event of before.vcal.getAllSubcomponents('vevent')) {
        if (event !== only) before.vcal.removeSubcomponent(event);
      }
      for (const name of ['rrule', 'rdate', 'exdate', 'recurrence-id']) only.removeAllProperties(name);
      changed = mutateEventIcs(before.vcal.toString(), { ...patch, scope: 'all', rrule: undefined });
    } else {
      if (patch.start !== undefined) this.useExactExdates(before);
      changed = mutateEventIcs(before.vcal.toString(), { ...patch, scope: 'all' });
      const after = new SeriesReader(changed, this.calendarTimezone);
      if (patch.rrule === undefined) shiftUntil(before, after);
      if (before.rule && after.rule && pattern(before.rule) === pattern(after.rule) &&
          (wallMs(before.start) !== wallMs(after.start) || before.timezone !== after.timezone ||
            before.start.isDate !== after.start.isDate)) {
        const matching = matchingExceptions(after);
        if (matching === null || matching < (matchingExceptions(before) ?? 0)) throw splitError('SPLIT_RULE_MISMATCH');
      }
      changed = after.vcal.toString();
      if (override) {
        // The selected occurrence had its own version, which has to show the change as well.
        const tz = extractPropTimezone(after.startProp) ?? 'UTC';
        const recurrenceId = formatRecurrenceKey(icalTimeToUtcMs(after.start, tz, tz), after.start.isDate);
        changed = mutateEventIcs(changed, { ...patch, scope: 'this', recurrenceId });
      }
    }
    const result = new SeriesReader(changed, this.calendarTimezone);
    const endProp = result.master.getFirstProperty('dtend');
    const end = firstTime(endProp);
    if (end && result.toMs(end, endProp) < result.toMs(result.start, result.startProp)) {
      throw new ValidationError('Event end time must be on or after start time');
    }
    return changed;
  }

  /** A date-only EXDATE of a timed series cannot follow a new time, so name the excluded occurrences. */
  private useExactExdates(series: SeriesReader): void {
    if (series.start.isDate) return;
    const days = new Set(series.slotsOf('exdate').filter((slot) => slot.time.isDate).map((slot) => dayOf(slot.time)));
    if (!days.size) return;
    const last = [...days].sort().at(-1)!;
    const slots = series.slotsOf('rdate').filter((slot) => days.has(dayOf(slot.time)));
    for (const slot of series.ruleSlots()) {
      if (dayOf(slot.time) > last) break;
      if (days.has(dayOf(slot.time))) slots.push({ ...slot, prop: series.startProp });
    }
    keepDates(series.master, 'exdate', (time) => !time.isDate);
    for (const { time, prop } of slots) {
      const exdate = new ICAL.Property('exdate');
      const tzid = prop?.getParameter('tzid');
      if (typeof tzid === 'string') exdate.setParameter('tzid', tzid);
      exdate.setValue(time);
      series.master.addProperty(exdate);
    }
  }

  /** Programs disagree whether a first event outside its rule uses up one of COUNT. */
  private assertCountable(series: SeriesReader): void {
    const original = new SeriesReader(this.rawIcs, this.calendarTimezone);
    const has = (part: string, value: string) => {
      const values = original.rule?.getComponent(part).map((item) => String(item).slice(-2)) ?? [];
      return values.length === 0 || values.includes(value);
    };
    // ical.js may return the first event even when BYDAY or BYMONTH excludes it.
    if (this.earlier[0]?.ms !== series.toMs(original.start, original.startProp) ||
        !has('BYDAY', ICAL.Recur.numericDayToIcalDay(original.start.dayOfWeek())) ||
        !has('BYMONTH', String(original.start.month))) throw splitError('SPLIT_UNSUPPORTED');
  }

  /** Intervals, week starts and positions can depend on the first event. Compare instead of assuming. */
  private verify(ics: string, expected: number[], openEnd: boolean): void {
    let i = 0;
    for (const slot of new SeriesReader(ics, this.calendarTimezone).ruleSlots()) {
      if (openEnd && i >= Math.min(expected.length, VERIFIED_OCCURRENCES)) return;
      if (slot.ms !== expected[i]) throw splitError('SPLIT_UNSUPPORTED');
      i += 1;
    }
    if (i !== expected.length) throw splitError('SPLIT_UNSUPPORTED');
  }
}
