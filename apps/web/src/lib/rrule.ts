export type RecurrencePreset =
  | 'none'
  | 'DAILY'
  | 'WEEKLY'
  | 'WEEKDAYS'
  | 'MONTHLY'
  | 'YEARLY'
  | 'CUSTOM';

export interface RecurrenceFormState {
  preset: RecurrencePreset;
  interval: number;
  count: string;
  customRrule: string;
}

export function parseRruleToFormState(rrule: string | null | undefined): RecurrenceFormState {
  if (!rrule || !rrule.trim()) {
    return { preset: 'none', interval: 1, count: '', customRrule: '' };
  }

  const clean = rrule.trim().replace(/^RRULE:/i, '');
  const parts = new Map<string, string>();
  for (const token of clean.split(';')) {
    const [k, v] = token.split('=');
    if (k && v) parts.set(k.toUpperCase(), v.toUpperCase());
  }

  const freq = parts.get('FREQ');
  const interval = Math.max(1, Number.parseInt(parts.get('INTERVAL') ?? '1', 10) || 1);
  const count = parts.get('COUNT') ?? '';
  const byday = parts.get('BYDAY');

  const knownKeys = new Set(['FREQ', 'INTERVAL', 'COUNT', 'BYDAY']);
  const hasExtraKeys = Array.from(parts.keys()).some((k) => !knownKeys.has(k));

  if (!hasExtraKeys && freq === 'WEEKLY' && byday === 'MO,TU,WE,TH,FR' && interval === 1) {
    return { preset: 'WEEKDAYS', interval: 1, count, customRrule: clean };
  }

  if (
    !hasExtraKeys &&
    !byday &&
    (freq === 'DAILY' || freq === 'WEEKLY' || freq === 'MONTHLY' || freq === 'YEARLY')
  ) {
    return { preset: freq, interval, count, customRrule: clean };
  }

  return { preset: 'CUSTOM', interval: 1, count: '', customRrule: clean };
}

export function buildRruleFromFormState(state: RecurrenceFormState): string | null {
  if (state.preset === 'none') return null;
  if (state.preset === 'CUSTOM') {
    const trimmed = state.customRrule.trim().replace(/^RRULE:/i, '');
    return trimmed.length > 0 ? trimmed : null;
  }

  const segments: string[] = [];
  if (state.preset === 'WEEKDAYS') {
    segments.push('FREQ=WEEKLY', 'BYDAY=MO,TU,WE,TH,FR');
  } else {
    segments.push(`FREQ=${state.preset}`);
    if (state.interval > 1) {
      segments.push(`INTERVAL=${Math.floor(state.interval)}`);
    }
  }

  const parsedCount = Number.parseInt(state.count, 10);
  if (!Number.isNaN(parsedCount) && parsedCount > 0) {
    segments.push(`COUNT=${parsedCount}`);
  }

  return segments.join(';');
}

export function describeRrule(rrule: string | null | undefined): string {
  const state = parseRruleToFormState(rrule);
  if (state.preset === 'none') return 'Does not repeat';
  if (state.preset === 'WEEKDAYS') {
    return state.count ? `Weekdays (${state.count}x)` : 'Every weekday (Mon–Fri)';
  }
  if (state.preset === 'CUSTOM') return state.customRrule;

  const unitMap: Record<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY', [string, string]> = {
    DAILY: ['day', 'days'],
    WEEKLY: ['week', 'weeks'],
    MONTHLY: ['month', 'months'],
    YEARLY: ['year', 'years'],
  };
  const [singular, plural] = unitMap[state.preset];
  const base = state.interval === 1 ? `Every ${singular}` : `Every ${state.interval} ${plural}`;
  return state.count ? `${base} (${state.count}x)` : base;
}
