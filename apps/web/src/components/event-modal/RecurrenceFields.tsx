import { useEffect, useState } from 'react';
import type { RecurrencePreviewQuery } from '@calvora/shared';
import { Repeat } from 'lucide-react';
import { ApiClientError } from '../../api/client';
import { useRecurrencePreviewQuery } from '../../api/queries';
import { parseDateKey } from '../../lib/datetime';
import { errorText } from '../../lib/errors';
import { getLocale, t } from '../../lib/i18n';
import type { MessageKey } from '../../lib/messages';
import {
  buildRruleFromFormState,
  monthlyPosition,
  WEEKDAYS,
  type RecurrenceFormState,
  type RecurrencePreset,
  type RuleContext,
  type Weekday,
} from '../../lib/rrule';

const PRESETS: Array<{ value: RecurrencePreset; label: MessageKey }> = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'WEEKDAYS', label: 'Weekdays (Mon-Fri)' },
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'YEARLY', label: 'Yearly' },
  { value: 'CUSTOM', label: 'Custom RRULE' },
];

const INTERVAL_LABELS: Partial<Record<RecurrencePreset, MessageKey>> = {
  DAILY: 'Repeat every (days)',
  WEEKLY: 'Repeat every (weeks)',
  MONTHLY: 'Repeat every (months)',
  YEARLY: 'Repeat every (years)',
};

const POSITIONS: Array<{ value: string; label: MessageKey }> = [
  { value: '1', label: 'First' },
  { value: '2', label: 'Second' },
  { value: '3', label: 'Third' },
  { value: '4', label: 'Fourth' },
  { value: '-1', label: 'Last' },
];

const CONTROL = 'w-full min-w-0 px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-brand-500';
const LABEL = 'block min-w-0 text-[11px] font-medium text-slate-500 space-y-1';

/** 4 January 2027 is a Monday. */
function weekdayName(day: Weekday, style: 'long' | 'short'): string {
  return new Intl.DateTimeFormat(getLocale(), { weekday: style, timeZone: 'UTC' })
    .format(Date.UTC(2027, 0, 4 + WEEKDAYS.indexOf(day)));
}

interface RecurrenceFieldsProps {
  value: RecurrenceFormState;
  onChange: (value: RecurrenceFormState) => void;
  disabled: boolean;
  context: RuleContext;
  /** Date of the first event, in the timezone of the rule. */
  startDateKey: string;
  timezone: string;
  /** Null while the rule or the event times are incomplete. */
  preview: RecurrencePreviewQuery | null;
  /** False when the first event may already lie outside the rule on purpose. */
  checkStart: boolean;
}

export function RecurrenceFields({
  value, onChange, disabled, context, startDateKey, timezone, preview, checkStart,
}: RecurrenceFieldsProps) {
  const set = (patch: Partial<RecurrenceFormState>) => onChange({ ...value, ...patch });
  const start = monthlyPosition(startDateKey);
  const weekdays = value.weekdays.length ? value.weekdays : [start.positionDay as Weekday];
  const monthDay = value.monthDay || String(parseDateKey(startDateKey).day);

  const choosePreset = (preset: RecurrencePreset) => {
    // Start custom text from the rule on screen, but never replace text that is already there.
    if (preset === 'CUSTOM' && !value.customRrule) {
      set({ preset, customRrule: buildRruleFromFormState(value, context) ?? '' });
    } else set({ preset });
  };

  return (
    <div className='space-y-2'>
      <span className='flex items-center gap-1 text-xs font-medium text-slate-600'>
        <Repeat className='w-3.5 h-3.5 text-slate-400' />
        {t('Recurrence')}
      </span>
      <select
        aria-label={t('Recurrence')}
        disabled={disabled}
        value={value.preset}
        onChange={(e) => choosePreset(e.target.value as RecurrencePreset)}
        className={CONTROL}
      >
        {PRESETS.map((p) => <option key={p.value} value={p.value}>{t(p.label)}</option>)}
      </select>

      {value.preset === 'CUSTOM' && (
        <input
          type='text'
          aria-label={t('Custom RRULE')}
          disabled={disabled}
          maxLength={1000}
          value={value.customRrule}
          onChange={(e) => set({ customRrule: e.target.value })}
          placeholder='FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=10'
          className={`${CONTROL} font-mono`}
        />
      )}

      {value.preset === 'WEEKLY' && (
        <div role='group' aria-label={t('Repeat on')} className='grid grid-cols-7 gap-1'>
          {WEEKDAYS.map((day) => {
            const selected = weekdays.includes(day);
            return (
              <button
                key={day}
                type='button'
                disabled={disabled}
                aria-pressed={selected}
                aria-label={weekdayName(day, 'long')}
                onClick={() => set({
                  weekdays: selected ? weekdays.filter((d) => d !== day) : [...weekdays, day],
                })}
                className={`min-w-0 rounded-md border py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-brand-500 ${
                  selected
                    ? 'border-brand-600 bg-brand-600 text-white'
                    : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {weekdayName(day, 'short')}
              </button>
            );
          })}
        </div>
      )}

      {value.preset === 'MONTHLY' && (
        <div className={`grid grid-cols-2 gap-2 ${value.monthly === 'position' ? 'sm:grid-cols-3' : ''}`}>
          <label className={`${LABEL} ${value.monthly === 'position' ? 'col-span-2 sm:col-span-1' : ''}`}>
            <span>{t('Repeat by')}</span>
            <select
              aria-label={t('Repeat by')}
              disabled={disabled}
              value={value.monthly}
              onChange={(e) => set(e.target.value === 'position'
                ? { monthly: 'position', ...start } : { monthly: 'date' })}
              className={CONTROL}
            >
              <option value='date'>{t('Day of the month')}</option>
              <option value='position'>{t('Position in the month')}</option>
            </select>
          </label>
          {value.monthly === 'date' ? (
            <label className={LABEL}>
              <span>{t('Month day')}</span>
              <select
                aria-label={t('Month day')}
                disabled={disabled}
                value={monthDay}
                onChange={(e) => set({ monthDay: e.target.value })}
                className={CONTROL}
              >
                {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                <option value='-1'>{t('Last day')}</option>
              </select>
            </label>
          ) : (
            <>
              <label className={LABEL}>
                <span>{t('Position')}</span>
                <select
                  aria-label={t('Position')}
                  disabled={disabled}
                  value={value.position}
                  onChange={(e) => set({ position: e.target.value })}
                  className={CONTROL}
                >
                  {POSITIONS.map((p) => <option key={p.value} value={p.value}>{t(p.label)}</option>)}
                </select>
              </label>
              <label className={LABEL}>
                <span>{t('Weekday')}</span>
                <select
                  aria-label={t('Weekday')}
                  disabled={disabled}
                  value={value.positionDay}
                  onChange={(e) => set({ positionDay: e.target.value as Weekday | 'WORKDAY' })}
                  className={CONTROL}
                >
                  {WEEKDAYS.map((day) => <option key={day} value={day}>{weekdayName(day, 'long')}</option>)}
                  <option value='WORKDAY'>{t('Working day (Mon-Fri)')}</option>
                </select>
              </label>
            </>
          )}
          {value.monthly === 'date' && Number(monthDay) > 28 && (
            <p className='col-span-2 text-[11px] text-slate-500'>{t('Months without this day are skipped.')}</p>
          )}
        </div>
      )}

      {value.preset !== 'none' && value.preset !== 'CUSTOM' && (
        <div className='grid grid-cols-2 sm:grid-cols-3 gap-2'>
          {INTERVAL_LABELS[value.preset] && (
            <label className={`${LABEL} col-span-2 sm:col-span-1`}>
              <span>{t(INTERVAL_LABELS[value.preset]!)}</span>
              <input
                aria-label={t(INTERVAL_LABELS[value.preset]!)}
                type='number'
                min={1}
                max={999}
                required
                disabled={disabled}
                value={value.interval}
                onChange={(e) => set({ interval: e.target.value })}
                className={CONTROL}
              />
            </label>
          )}
          <label className={LABEL}>
            <span>{t('Series ends')}</span>
            <select
              aria-label={t('Series ends')}
              disabled={disabled}
              value={value.end}
              onChange={(e) => set({ end: e.target.value as RecurrenceFormState['end'] })}
              className={CONTROL}
            >
              <option value='never'>{t('Never')}</option>
              <option value='count'>{t('After a number of events')}</option>
              <option value='until'>{t('On a date')}</option>
            </select>
          </label>
          {value.end === 'count' && (
            <label className={LABEL}>
              <span>{t('Number of events')}</span>
              <input
                aria-label={t('Number of events')}
                type='number'
                min={1}
                max={999}
                required
                disabled={disabled}
                value={value.count}
                onChange={(e) => set({ count: e.target.value })}
                className={CONTROL}
              />
            </label>
          )}
          {value.end === 'until' && (
            <label className={LABEL}>
              <span>{t('Last date (included)')}</span>
              <input
                aria-label={t('Last date (included)')}
                type='date'
                required
                disabled={disabled}
                value={value.until}
                onChange={(e) => set({ until: e.target.value })}
                className={CONTROL}
              />
            </label>
          )}
        </div>
      )}

      {value.preset !== 'none' && preview && (
        <Preview query={preview} timezone={timezone} startUtcMs={checkStart ? context.startUtcMs : null} />
      )}
    </div>
  );
}

function Preview({ query, timezone, startUtcMs }: {
  query: RecurrencePreviewQuery;
  timezone: string;
  startUtcMs: number | null;
}) {
  // Wait for a pause in typing before asking the server.
  const key = JSON.stringify(query);
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(key), 300);
    return () => window.clearTimeout(timer);
  }, [key]);
  const { data, error } = useRecurrencePreviewQuery(JSON.parse(settled) as RecurrencePreviewQuery);

  const format = (ms: number) => new Intl.DateTimeFormat(getLocale(), {
    timeZone: data?.isAllDay ? 'UTC' : timezone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  }).format(ms);
  return (
    <div aria-live='polite' className='rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-2 text-xs text-slate-600'>
      {settled !== key || (!data && !error) ? t('Calculating dates...') : error ? (
        <span className='text-red-700'>
          {error instanceof ApiClientError && error.code.startsWith('SPLIT_') ? errorText(error)
            : error instanceof ApiClientError && error.status === 400
            ? t('This rule is invalid or never occurs.') : t('Could not calculate the dates.')}
        </span>
      ) : data && data.startsUtcMs.length === 0 ? t('No dates match this rule.') : data && (
        <>
          <span className='font-medium'>{t('First dates')}</span>
          <ul aria-label={t('First dates')} className='mt-1 flex flex-wrap gap-x-3 gap-y-0.5'>
            {data.startsUtcMs.map((ms) => <li key={ms}>{format(ms)}</li>)}
            {data.hasMore && <li aria-hidden='true'>…</li>}
          </ul>
          {startUtcMs !== null && data.startsUtcMs[0] !== startUtcMs && (
            <p className='mt-1 text-amber-700'>
              {t('The start date does not match this rule. Other calendar apps may still show an event on it.')}
            </p>
          )}
        </>
      )}
    </div>
  );
}
