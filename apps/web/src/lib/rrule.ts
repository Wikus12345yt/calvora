import { formatDateKey, getZonedParts, parseDateKey, zonedDateTimeToUtcMs } from './datetime';
import type { MessageKey } from './messages';

export type RecurrencePreset =
  | 'none'
  | 'DAILY'
  | 'WEEKLY'
  | 'WEEKDAYS'
  | 'MONTHLY'
  | 'YEARLY'
  | 'CUSTOM';

/** Monday first, numbered like ZonedDateParts.weekday. */
export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const WORKDAYS = 'MO,TU,WE,TH,FR';
const MAX_NUMBER = 999;

export interface RecurrenceFormState {
  preset: RecurrencePreset;
  interval: string;
  /** Empty: the weekday of the start date. */
  weekdays: Weekday[];
  monthly: 'date' | 'position';
  /** '1'–'31', '-1' for the last day, empty for the day of the start date. */
  monthDay: string;
  position: string;
  positionDay: Weekday | 'WORKDAY';
  end: 'never' | 'count' | 'until';
  count: string;
  /** Last included date, as a date key in the timezone of the event. */
  until: string;
  /** Kept from the original rule; it changes the meaning of multi-week intervals. */
  weekStart: string;
  customRrule: string;
}

export const NO_RECURRENCE: RecurrenceFormState = {
  preset: 'none', interval: '1', weekdays: [], monthly: 'date', monthDay: '', position: '1',
  positionDay: 'MO', end: 'never', count: '', until: '', weekStart: '', customRrule: '',
};

/** UNTIL has to match the kind of DTSTART, and its last day depends on the event timezone. */
export interface RuleContext {
  isAllDay: boolean;
  /** Null for a floating local time. */
  timezone: string | null;
  startUtcMs: number;
}

const inRange = (value: string) => /^[1-9]\d{0,2}$/.test(value);

/** Null when the last day cannot be stated without changing which occurrences are included. */
function untilToDateKey(until: string, context: RuleContext): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(until);
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (context.isAllDay) return date;
  if (!match[4]) return null;
  if (!match[7]) return context.timezone === null && until.endsWith('T235959') ? date : null;
  if (context.timezone === null) return null;
  const last = getZonedParts(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!, +match[4], +match[5]!, +match[6]!),
    context.timezone);
  const start = getZonedParts(context.startUtcMs, context.timezone);
  const seconds = (p: typeof last) => p.hour * 3600 + p.minute * 60 + p.second;
  // An UNTIL before the start hour ends the series on the previous day.
  const day = new Date(Date.UTC(last.year, last.month - 1, last.day - (seconds(last) < seconds(start) ? 1 : 0)));
  return formatDateKey(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
}

function dateKeyToUntil(dateKey: string, context: RuleContext): string {
  const compact = dateKey.replaceAll('-', '');
  if (context.isAllDay) return compact;
  if (context.timezone === null) return `${compact}T235959`;
  const { year, month, day } = parseDateKey(dateKey);
  const end = new Date(zonedDateTimeToUtcMs(year, month, day, 23, 59, context.timezone, 59));
  return end.toISOString().replace(/[-:]|\.\d{3}/g, '');
}

/** Rules the form cannot represent exactly are kept as unchanged custom text. */
export function parseRruleToFormState(
  rrule: string | null | undefined,
  context?: RuleContext,
): RecurrenceFormState {
  const clean = rrule?.trim().replace(/^RRULE:/i, '');
  if (!clean) return NO_RECURRENCE;
  const custom: RecurrenceFormState = { ...NO_RECURRENCE, preset: 'CUSTOM', customRrule: clean };

  const parts = new Map<string, string>();
  for (const token of clean.split(';')) {
    const match = /^([A-Z]+)=([^=]+)$/.exec(token.toUpperCase());
    if (!match || parts.has(match[1]!)) return custom;
    parts.set(match[1]!, match[2]!);
  }
  const take = (key: string) => {
    const value = parts.get(key);
    parts.delete(key);
    return value;
  };

  const state: RecurrenceFormState = { ...NO_RECURRENCE };
  const freq = take('FREQ');
  state.interval = take('INTERVAL') ?? '1';
  state.weekStart = take('WKST') ?? '';
  if (!inRange(state.interval)) return custom;
  if (state.weekStart && !WEEKDAYS.includes(state.weekStart as Weekday)) return custom;

  const count = take('COUNT');
  const until = take('UNTIL');
  if (count !== undefined && until !== undefined) return custom;
  if (count !== undefined) {
    if (!inRange(count)) return custom;
    state.end = 'count';
    state.count = count;
  }
  if (until !== undefined) {
    const date = context && untilToDateKey(until, context);
    if (!date) return custom;
    state.end = 'until';
    state.until = date;
  }

  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return custom;
  state.preset = freq;
  if (freq === 'WEEKLY') {
    const days = take('BYDAY')?.split(',') ?? [];
    if (days.some(day => !WEEKDAYS.includes(day as Weekday))) return custom;
    state.weekdays = WEEKDAYS.filter(day => days.includes(day));
    if (state.interval === '1' && state.weekdays.join() === WORKDAYS) {
      state.preset = 'WEEKDAYS';
      state.weekdays = [];
    }
  }
  if (freq === 'MONTHLY') {
    const monthDay = take('BYMONTHDAY');
    const byDay = take('BYDAY');
    const bySetPos = take('BYSETPOS');
    if (monthDay !== undefined) {
      if (byDay || bySetPos || !/^(-1|[1-9]|[12]\d|3[01])$/.test(monthDay)) return custom;
      state.monthDay = monthDay;
    } else if (byDay !== undefined) {
      const single = /^(-1|[1-4])?(MO|TU|WE|TH|FR|SA|SU)$/.exec(byDay);
      const workday = WEEKDAYS.filter(day => byDay.split(',').includes(day)).join() === WORKDAYS &&
        byDay.length === WORKDAYS.length;
      const position = single?.[1] ?? bySetPos;
      if ((!single && !workday) || (single?.[1] && bySetPos) ||
          !position || !/^(-1|[1-4])$/.test(position)) return custom;
      state.monthly = 'position';
      state.position = position;
      state.positionDay = workday ? 'WORKDAY' : single![2] as Weekday;
    } else if (bySetPos !== undefined) return custom;
  }
  return parts.size ? custom : state;
}

export function buildRruleFromFormState(state: RecurrenceFormState, context?: RuleContext): string | null {
  if (state.preset === 'none') return null;
  if (state.preset === 'CUSTOM') return state.customRrule.trim().replace(/^RRULE:/i, '') || null;

  const segments: string[] = [];
  if (state.preset === 'WEEKDAYS') {
    segments.push('FREQ=WEEKLY', `BYDAY=${WORKDAYS}`);
  } else {
    segments.push(`FREQ=${state.preset}`);
    if (state.interval !== '1') segments.push(`INTERVAL=${state.interval}`);
    if (state.preset === 'WEEKLY' && state.weekdays.length) {
      segments.push(`BYDAY=${WEEKDAYS.filter(day => state.weekdays.includes(day)).join()}`);
    }
    if (state.preset === 'MONTHLY') {
      if (state.monthly === 'date') {
        if (state.monthDay) segments.push(`BYMONTHDAY=${state.monthDay}`);
      } else if (state.positionDay === 'WORKDAY') {
        segments.push(`BYDAY=${WORKDAYS}`, `BYSETPOS=${state.position}`);
      } else {
        segments.push(`BYDAY=${state.position}${state.positionDay}`);
      }
    }
  }
  if (state.weekStart) segments.push(`WKST=${state.weekStart}`);
  if (state.end === 'count') segments.push(`COUNT=${state.count}`);
  if (state.end === 'until' && state.until && context) segments.push(`UNTIL=${dateKeyToUntil(state.until, context)}`);
  return segments.join(';');
}

/** The date of the start as the recurrence engine sees it. */
export function ruleStartDateKey(context: RuleContext, displayTimezone: string): string {
  const p = getZonedParts(context.startUtcMs, context.isAllDay ? 'UTC' : context.timezone ?? displayTimezone);
  return formatDateKey(p.year, p.month, p.day);
}

/** Returns null when the rule can be saved. */
export function recurrenceError(state: RecurrenceFormState, startDateKey: string): MessageKey | null {
  if (state.preset === 'none') return null;
  if (state.preset === 'CUSTOM') return state.customRrule.trim() ? null : 'Enter a recurrence rule.';
  if (!inRange(state.interval)) return 'The repeat interval must be a number from 1 to 999.';
  if (state.end === 'count' && !inRange(state.count)) return 'The number of occurrences must be from 1 to 999.';
  if (state.end === 'until') {
    if (!/^\d{4}-/.test(state.until)) return 'Select the last date of the series.';
    if (state.until < startDateKey) return 'The last date cannot be before the first event.';
  }
  return null;
}

const untilOf = (rule: string | null) => /(?:^|;)UNTIL=([^;]*)/i.exec(rule ?? '')?.[1];

/**
 * The rule to send for a saved event, or undefined to leave it untouched. New event times may
 * require the same last day to be written differently; otherwise only the user's own edits count.
 */
export function changedRrule(
  state: RecurrenceFormState,
  original: string | null,
  before: RuleContext,
  after: RuleContext,
): string | null | undefined {
  const rule = buildRruleFromFormState(state, after);
  const initial = parseRruleToFormState(original, before);
  if (buildRruleFromFormState(state, before) !== buildRruleFromFormState(initial, before)) return rule;
  const moved = before.isAllDay !== after.isAllDay || before.timezone !== after.timezone ||
    before.startUtcMs !== after.startUtcMs;
  return moved && initial.end === 'until' && untilOf(rule) !== untilOf(original) ? rule : undefined;
}

const COUNT = /(^|;)COUNT=(\d+)/i;

/** The rule as it applies from a later occurrence, when only some of COUNT remain. */
export function remainingRule(rule: string, remaining: number | undefined): string {
  return remaining === undefined ? rule : rule.replace(COUNT, `$1COUNT=${remaining}`);
}

/** Keep an unedited number of events in step when the form starts to describe another part of the series. */
export function changeRuleCount(state: RecurrenceFormState, from: string, to: string): RecurrenceFormState {
  const [before, after] = [COUNT.exec(from)?.[2], COUNT.exec(to)?.[2]];
  if (!before || !after) return state;
  return {
    ...state,
    count: state.end === 'count' && state.count === before ? after : state.count,
    customRrule: COUNT.exec(state.customRrule)?.[2] === before
      ? state.customRrule.replace(COUNT, `$1COUNT=${after}`) : state.customRrule,
  };
}

/** Defaults for a monthly position, such as "second Tuesday", taken from the start date. */
export function monthlyPosition(startDateKey: string): Pick<RecurrenceFormState, 'position' | 'positionDay'> {
  const { year, month, day } = parseDateKey(startDateKey);
  const week = Math.ceil(day / 7);
  return {
    position: week > 4 ? '-1' : String(week),
    positionDay: WEEKDAYS[(new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7]!,
  };
}
