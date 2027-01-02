import { t } from '../../lib/i18n';
import { useCallback, useEffect, useLayoutEffect, useState, type FormEvent } from 'react';
import type {
  CalendarDto,
  CreateEventRequest,
  EventOccurrenceDto,
  EventStatus,
  MoveEventRequest,
  RecurrenceEditScope,
  RecurrencePreviewQuery,
  UpdateEventRequest,
} from '@calvora/shared';
import { Calendar as CalendarIcon, ClipboardCopy, Copy, Loader2, MapPin, Trash2, X } from 'lucide-react';
import { IcsExportButton } from '../layout/IcsExportButton';
import { MoveEventFields } from './MoveEventFields';
import { RecurrenceFields } from './RecurrenceFields';
import { ReminderFields } from './ReminderFields';
import { calendarLabel } from '../../lib/calendars';
import { reminderDefaults } from '../../lib/reminder-defaults';
import type { MessageKey } from '../../lib/messages';
import { copyDraft } from '../../lib/event-copy';
import { changedReminders } from '../../lib/reminders';
import type { ReminderNotifications } from '../../hooks/useReminderNotifications';
import {
  addDaysToDateKey,
  dateKeyToStartOfDayIso,
  formatDateKey,
  formatDateTimeInputValue,
  getZonedParts,
  isValidTimezone,
  parseDateTimeInputToIso,
} from '../../lib/datetime';
import {
  buildRruleFromFormState,
  changedRrule,
  changeRuleCount,
  NO_RECURRENCE,
  parseRruleToFormState,
  recurrenceError,
  remainingRule,
  ruleStartDateKey,
  type RecurrenceFormState,
  type RuleContext,
} from '../../lib/rrule';

export interface EventModalDraft {
  startIso: string;
  endIso: string;
  isAllDay: boolean;
  summary?: string;
  description?: string;
  linkedTodoUid?: string | null;
  // Set when duplicating an event.
  calendarId?: string;
  location?: string;
  reminderMinutes?: number[];
  rrule?: string | null;
  /** Keeps a copied series in its own timezone. */
  timezone?: string;
}

interface EventModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  calendars: CalendarDto[];
  timezone: string;
  occurrences: EventOccurrenceDto[];
  initialEvent: EventOccurrenceDto | null;
  initialDraft: EventModalDraft | null;
  isSaving: boolean;
  isDeleting: boolean;
  errorMessage: string | null;
  notifications: ReminderNotifications;
  onClose: () => void;
  onCreate: (input: CreateEventRequest) => void;
  onUpdate: (uid: string, input: UpdateEventRequest) => void;
  onDelete: (params: {
    uid: string;
    calendarId: string;
    etag: string | null;
    scope: RecurrenceEditScope;
    recurrenceId: string | null;
  }) => void;
  onDuplicate: (draft: EventModalDraft) => void;
  onCopy: (event: EventOccurrenceDto) => void;
  onMove: (uid: string, input: MoveEventRequest) => void;
}

function utcMsToDateKey(utcMs: number, tz: string): string {
  const p = getZonedParts(utcMs, tz);
  return formatDateKey(p.year, p.month, p.day);
}

/** The first event of a series decides how its rule is read, not the selected occurrence. */
function savedRuleContext(
  event: EventOccurrenceDto, displayTimezone: string, scope: RecurrenceEditScope = 'all',
): RuleContext {
  const { isAllDay, timezone, startUtcMs } = event.series ?? event;
  return {
    isAllDay,
    startUtcMs: scope === 'following' && event.recurrenceId ? Date.parse(event.recurrenceId) : startUtcMs,
    timezone: timezone === null || isValidTimezone(timezone) ? timezone : displayTimezone,
  };
}

/** The rule for the events a change applies to. */
function savedRule(event: EventOccurrenceDto, scope: RecurrenceEditScope): string | null {
  return event.rrule && scope === 'following' ? remainingRule(event.rrule, event.series?.remainingCount) : event.rrule;
}

const SCOPES: Array<{ value: RecurrenceEditScope; label: MessageKey }> = [
  { value: 'this', label: 'This event' },
  { value: 'following', label: 'This and following' },
  { value: 'all', label: 'Entire series' },
];

export function EventModal({
  isOpen,
  mode,
  calendars,
  timezone,
  occurrences,
  initialEvent,
  initialDraft,
  isSaving,
  isDeleting,
  errorMessage,
  notifications,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
  onDuplicate,
  onCopy,
  onMove,
}: EventModalProps) {
  const { accountId } = notifications;
  const writableCalendars = calendars.filter((c) => c.supportsVevent && !c.readOnly);
  const defaultCalendarId = writableCalendars[0]?.id;
  const existingCalendar = initialEvent
    ? calendars.find((c) => c.id === initialEvent.calendarId) ?? null
    : null;
  const isReadOnly = mode === 'edit' && (!existingCalendar || existingCalendar.readOnly);

  const [calendarId, setCalendarId] = useState<string>('');
  const unavailable = mode === 'create' && !writableCalendars.some((c) => c.id === calendarId);
  const [summary, setSummary] = useState('');
  const [isAllDay, setIsAllDay] = useState(false);
  const [startDateTime, setStartDateTime] = useState('');
  const [endDateTime, setEndDateTime] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<EventStatus>('CONFIRMED');
  const [reminders, setReminders] = useState<number[]>([]);
  // Default reminders follow the all-day switch until they are edited.
  const [usesDefaultReminders, setUsesDefaultReminders] = useState(false);
  const [recurrence, setRecurrence] = useState<RecurrenceFormState>(NO_RECURRENCE);
  const [scope, setScope] = useState<RecurrenceEditScope>('all');
  const [validationError, setValidationError] = useState<string | null>(null);
  // Null means the fields were just reset and the next render holds the clean values.
  const [baseline, setBaseline] = useState<string | null>('');
  const [initialCalendarId, setInitialCalendarId] = useState('');
  const isRuleUnchanged = mode === 'edit' && initialEvent !== null && JSON.stringify(recurrence) ===
    JSON.stringify(parseRruleToFormState(savedRule(initialEvent, scope), savedRuleContext(initialEvent, timezone, scope)));
  const formValues = JSON.stringify([
    summary, isAllDay, startDateTime, endDateTime, startDate, endDate,
    location, description, status, reminders, isRuleUnchanged || recurrence,
  ]);
  const isDirty = isOpen && !isReadOnly && baseline !== null &&
    (formValues !== baseline || calendarId !== initialCalendarId);

  useLayoutEffect(() => {
    if (!isOpen) return;
    setBaseline(null);
    setInitialCalendarId(mode === 'edit' && initialEvent ? initialEvent.calendarId : '');
    setValidationError(null);
    setScope(initialEvent?.isRecurring ? 'this' : 'all');

    if (mode === 'edit' && initialEvent) {
      setCalendarId(initialEvent.calendarId);
      setSummary(initialEvent.summary);
      setIsAllDay(initialEvent.isAllDay);
      // All-day events are stored as UTC midnights.
      const eventTimezone = initialEvent.isAllDay ? 'UTC' : timezone;
      setStartDateTime(formatDateTimeInputValue(initialEvent.startUtcMs, eventTimezone));
      setEndDateTime(formatDateTimeInputValue(initialEvent.endUtcMs, eventTimezone));
      const startDk = utcMsToDateKey(initialEvent.startUtcMs, eventTimezone);
      const endDk = utcMsToDateKey(
        Math.max(initialEvent.startUtcMs, initialEvent.endUtcMs - 1),
        eventTimezone,
      );
      setStartDate(startDk);
      setEndDate(endDk);
      setLocation(initialEvent.location ?? '');
      setDescription(initialEvent.description ?? '');
      const s = initialEvent.status;
      setStatus(s === 'TENTATIVE' || s === 'CANCELLED' ? s : 'CONFIRMED');
      setRecurrence(parseRruleToFormState(initialEvent.rrule, savedRuleContext(initialEvent, timezone)));
      setReminders(initialEvent.reminderMinutes);
      setUsesDefaultReminders(false);
      return;
    }

    setCalendarId(initialDraft?.calendarId ?? '');
    setInitialCalendarId(initialDraft?.calendarId ?? '');
    setSummary(initialDraft?.summary ?? '');
    setDescription(initialDraft?.description ?? '');
    setLocation(initialDraft?.location ?? '');
    setStatus('CONFIRMED');
    setReminders(initialDraft?.reminderMinutes ??
      reminderDefaults.get(accountId)[initialDraft?.isAllDay ? 'allDay' : 'timed']);
    setUsesDefaultReminders(!initialDraft?.reminderMinutes);

    const nowMs = Date.now();
    const startMs = initialDraft ? Date.parse(initialDraft.startIso) : nowMs;
    const endMs = initialDraft ? Date.parse(initialDraft.endIso) : nowMs + 60 * 60_000;
    const draftAllDay = Boolean(initialDraft?.isAllDay);
    setIsAllDay(draftAllDay);
    setStartDateTime(formatDateTimeInputValue(startMs, timezone));
    setEndDateTime(formatDateTimeInputValue(endMs, timezone));
    const startDk = utcMsToDateKey(startMs, timezone);
    const endDk = draftAllDay
      ? utcMsToDateKey(Math.max(startMs, endMs - 1), timezone)
      : utcMsToDateKey(endMs, timezone);
    setStartDate(startDk);
    setEndDate(endDk);
    setRecurrence(parseRruleToFormState(initialDraft?.rrule, {
      isAllDay: draftAllDay,
      timezone: initialDraft?.timezone ?? timezone,
      startUtcMs: draftAllDay ? Date.parse(dateKeyToStartOfDayIso(startDk, 'UTC')) : startMs,
    }));
  }, [isOpen, mode, initialEvent, initialDraft, timezone, accountId]);

  // Calendar metadata changes on every sync. Only initialize an empty selection;
  // never clear a draft or silently move it if its calendar stops being writable.
  useLayoutEffect(() => {
    if (isOpen && mode === 'create' && !calendarId && defaultCalendarId) {
      setCalendarId(defaultCalendarId);
      setInitialCalendarId(defaultCalendarId);
    }
  }, [isOpen, mode, calendarId, defaultCalendarId]);

  useLayoutEffect(() => {
    if (isOpen && baseline === null) setBaseline(formValues);
  }, [isOpen, baseline, formValues]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const requestClose = useCallback(() => {
    if (isSaving || isDeleting) return;
    if (isDirty && !window.confirm(t('Discard unsaved changes?'))) return;
    onClose();
  }, [isDirty, isSaving, isDeleting, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, requestClose]);

  if (!isOpen) return null;

  const changeScope = (next: RecurrenceEditScope) => {
    if (initialEvent) {
      setRecurrence(changeRuleCount(recurrence, savedRule(initialEvent, scope) ?? '', savedRule(initialEvent, next) ?? ''));
    }
    setScope(next);
  };

  const confirmSeries = (question: string) => {
    if (!initialEvent) return false;
    const visible = occurrences.filter(event => event.objectId === initialEvent.objectId &&
        (scope !== 'following' || (event.recurrenceId ?? '') >= (initialEvent.recurrenceId ?? '')))
      .sort((a, b) => a.startUtcMs - b.startUtcMs);
    const dates = (visible.length ? visible : [initialEvent]).slice(0, 5).map(event =>
      event.isAllDay ? new Date(event.startUtcMs).toISOString().slice(0, 10)
        : formatDateTimeInputValue(event.startUtcMs, timezone).replace('T', ' '));
    return window.confirm(question + '\n\n' + t('Current examples: {dates}', { dates: dates.join(', ') }));
  };

  // A year typed with too many digits would overflow Date while the form renders.
  const hasTimes = (isAllDay ? [startDate, endDate] : [startDateTime, endDateTime]).every((v) => /^\d{4}-/.test(v));
  // All-day events are stored as UTC midnights with an exclusive end.
  const startIso = !hasTimes ? '' : isAllDay
    ? dateKeyToStartOfDayIso(startDate, 'UTC') : parseDateTimeInputToIso(startDateTime, timezone);
  const endIso = !hasTimes ? '' : isAllDay
    ? dateKeyToStartOfDayIso(addDaysToDateKey(endDate, 1), 'UTC') : parseDateTimeInputToIso(endDateTime, timezone);

  // Compare the displayed values, not rounded ISO timestamps. An occurrence's
  // dates must not replace the series anchor during a metadata-only edit.
  const timeChanged = !initialEvent || isAllDay !== initialEvent.isAllDay || (isAllDay
    ? startDate !== utcMsToDateKey(initialEvent.startUtcMs, 'UTC') ||
      endDate !== utcMsToDateKey(Math.max(initialEvent.startUtcMs, initialEvent.endUtcMs - 1), 'UTC')
    : startDateTime !== formatDateTimeInputValue(initialEvent.startUtcMs, timezone) ||
      endDateTime !== formatDateTimeInputValue(initialEvent.endUtcMs, timezone));

  const savedTimezone = mode === 'create' ? initialDraft?.timezone ?? timezone : timezone;
  const savedContext = initialEvent && savedRuleContext(initialEvent, timezone, scope);
  const ruleContext: RuleContext = timeChanged || !savedContext
    ? { isAllDay, timezone: savedTimezone, startUtcMs: hasTimes ? Date.parse(startIso) : Date.now() }
    : savedContext;
  const ruleStartDate = ruleStartDateKey(ruleContext, timezone);
  const validTimes = hasTimes && (!timeChanged || Date.parse(endIso) > Date.parse(startIso));
  const previewRule = validTimes && !recurrenceError(recurrence, ruleStartDate)
    ? buildRruleFromFormState(recurrence, ruleContext) : null;
  const preview: RecurrencePreviewQuery | null = previewRule === null ? null : {
    rrule: previewRule,
    ...(initialEvent ? { calendarId: initialEvent.calendarId, uid: initialEvent.uid } : {}),
    ...(scope === 'following' && initialEvent?.recurrenceId ? { recurrenceId: initialEvent.recurrenceId } : {}),
    ...(timeChanged ? {
      start: startIso, end: endIso, isAllDay: isAllDay ? 'true' : 'false', timezone: savedTimezone,
    } : {}),
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const trimmedSummary = summary.trim();
    if (!trimmedSummary) {
      setValidationError(t('Event title is required.'));
      return;
    }
    if (!calendarId || unavailable || isReadOnly) {
      setValidationError(t('Please select a writable calendar.'));
      return;
    }

    if (!hasTimes) {
      setValidationError(isAllDay ? t('Start and end dates are required.') : t('Start and end times are required.'));
      return;
    }
    if (timeChanged && Date.parse(endIso) <= Date.parse(startIso)) {
      setValidationError(t('End time must be after start time.'));
      return;
    }

    const newRule = savedContext
      ? changedRrule(recurrence, savedRule(initialEvent, scope), savedContext, ruleContext)
      : buildRruleFromFormState(recurrence, ruleContext);
    const ruleError = newRule === undefined || (mode === 'edit' && scope === 'this')
      ? null : recurrenceError(recurrence, ruleStartDate);
    if (ruleError) {
      setValidationError(t(ruleError));
      return;
    }

    if (mode === 'create') {
      onCreate({
        calendarId,
        summary: trimmedSummary,
        start: startIso,
        end: endIso,
        isAllDay,
        timezone: savedTimezone,
        location: location.trim() ? location.trim() : null,
        description: description.trim() ? description.trim() : null,
        status,
        rrule: newRule,
        linkedTodoUid: initialDraft?.linkedTodoUid ?? null,
        reminderMinutes: reminders,
      });
      return;
    }

    if (initialEvent) {
      // Without a change there is no reason to split the series.
      if (scope === 'following' && !isDirty) {
        onClose();
        return;
      }
      if (initialEvent.isRecurring && scope !== 'this' && (timeChanged || newRule !== undefined)) {
        const following = scope === 'following';
        const question = timeChanged
          ? (following ? t('Use these dates for the selected event and move all following ones to match?')
            : t('Use these dates as the new start and end of the first event in the series?')) +
            '\n' + (isAllDay ? startDate + ' – ' + endDate : startDateTime + ' – ' + endDateTime)
          : following ? t('Change the recurrence of this and all following events?')
            : t('Change the recurrence of the entire series?');
        if (!confirmSeries(question)) return;
      }
      onUpdate(initialEvent.uid, {
        calendarId: initialEvent.calendarId,
        etag: initialEvent.etag,
        scope: initialEvent.isRecurring ? scope : 'all',
        recurrenceId: initialEvent.isRecurring
          ? initialEvent.recurrenceId ?? initialEvent.start
          : null,
        summary: summary === initialEvent.summary ? undefined : trimmedSummary,
        ...(timeChanged ? { start: startIso, end: endIso, isAllDay, timezone } : {}),
        location: location === (initialEvent.location ?? '') ? undefined : location.trim() || null,
        description: description === (initialEvent.description ?? '') ? undefined : description.trim() || null,
        status: status === (initialEvent.status ?? 'CONFIRMED') ? undefined : status,
        rrule: initialEvent.isRecurring && scope === 'this' ? undefined : newRule,
        reminderMinutes: changedReminders(initialEvent.reminderMinutes, reminders),
      });
    }
  };

  const handleDeleteClick = () => {
    if (!initialEvent) return;
    if (initialEvent.isRecurring && scope !== 'this' && !confirmSeries(scope === 'following'
      ? t('Delete this event and all following events in the series?')
      : t('Delete the entire series, including all occurrences?'))) return;
    onDelete({
      uid: initialEvent.uid,
      calendarId: initialEvent.calendarId,
      etag: initialEvent.etag,
      scope: initialEvent.isRecurring ? scope : 'all',
      recurrenceId: initialEvent.isRecurring
        ? initialEvent.recurrenceId ?? initialEvent.start
        : null,
    });
  };

  const handleDuplicate = () => {
    if (!initialEvent || (isDirty && !window.confirm(t('Discard unsaved changes?')))) return;
    const wholeSeries = initialEvent.isRecurring && scope === 'all';
    const event = wholeSeries ? { ...initialEvent, ...initialEvent.series } : initialEvent;
    onDuplicate(copyDraft(event, timezone, calendars, wholeSeries ? event.rrule : null));
  };

  const handleCopy = () => {
    if (!initialEvent || (isDirty && !window.confirm(t('Discard unsaved changes?')))) return;
    onCopy(initialEvent);
  };

  const handleMove = (target: CalendarDto) => {
    if (!initialEvent || (isDirty && !window.confirm(t('Discard unsaved changes?')))) return;
    if (initialEvent.isRecurring && !confirmSeries(
      t('Move the entire series, including changed occurrences, to {calendar}?', { calendar: target.displayName }))) return;
    setValidationError(null);
    onMove(initialEvent.uid, {
      calendarId: initialEvent.calendarId, targetCalendarId: target.id, etag: initialEvent.etag,
    });
  };

  const combinedError = validationError ?? errorMessage;

  return (
    <div
      role='dialog'
      aria-modal='true'
      aria-label={mode === 'create' ? t('Create event') : t('Edit event')}
      className='fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4'
      onClick={requestClose}
    >
      <div
        className='w-full max-w-lg max-h-[94dvh] flex flex-col rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden'
        onClick={(e) => e.stopPropagation()}
      >
        <div className='flex flex-wrap items-center gap-1 px-5 py-3.5 border-b border-slate-100'>
          <h3 className='mr-auto text-sm font-semibold text-slate-900'>
            {mode === 'create'
              ? t('New Event')
              : isReadOnly
                ? t('Event Details (Read-only)')
                : t('Edit Event')}
          </h3>
          {mode === 'edit' && initialEvent && (
            <IcsExportButton key={initialEvent.objectId}
              target={{ kind: 'event', calendarId: initialEvent.calendarId,
                objectId: initialEvent.objectId, recurring: initialEvent.isRecurring }}
              disabled={isSaving || isDeleting || initialEvent.syncStatus !== 'synced'} />
          )}
          <button
            type='button'
            onClick={requestClose}
            aria-label={t('Close modal')}
            className='p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100'
          >
            <X className='w-4 h-4' />
          </button>
        </div>

        <form onSubmit={handleSubmit} className='p-4 sm:p-5 space-y-4 min-h-0 overflow-y-auto'>
          <div>
            <input
              type='text'
              autoFocus
              disabled={isReadOnly}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder={t('Add title')}
              className='w-full text-base font-medium text-slate-900 placeholder:text-slate-400 border-b border-slate-200 pb-2 focus:outline-none focus:border-brand-600 disabled:bg-transparent'
            />
          </div>

          {mode === 'edit' && initialEvent?.isRecurring && !isReadOnly && (
            <div className='rounded-lg bg-slate-50 border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs'>
              <span className='font-medium text-slate-700'>{t('Apply changes to:')}</span>
              <div role='group' aria-label={t('Apply changes to:')}
                className='grid w-full grid-cols-3 rounded-md border border-slate-200 bg-white p-0.5 sm:w-auto'>
                {SCOPES.map(({ value, label }) => (
                  <button
                    key={value}
                    type='button'
                    aria-pressed={scope === value}
                    onClick={() => changeScope(value)}
                    className={'min-w-0 px-1.5 sm:px-2.5 py-1 rounded text-xs font-medium ' +
                      (scope === value ? 'bg-brand-600 text-white' : 'text-slate-600 hover:text-slate-900')}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
            <div>
              <label className='block text-xs font-medium text-slate-600 mb-1'>
                <span className='inline-flex items-center gap-1'>
                  <CalendarIcon className='w-3.5 h-3.5 text-slate-400' />
                  {t('Calendar')}
                </span>
              </label>
              <select
                disabled={mode === 'edit' || isReadOnly}
                aria-label={t('Calendar')}
                value={unavailable ? '' : calendarId}
                onChange={(e) => setCalendarId(e.target.value)}
                className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-500'
              >
                {unavailable && <option value='' disabled>{t('Select a writable calendar')}</option>}
                {(mode === 'create' ? writableCalendars : calendars).map((cal) => (
                  <option key={cal.id} value={cal.id}>
                    {calendarLabel(cal)}
                  </option>
                ))}
              </select>
              {existingCalendar?.readOnly && <p className='mt-1 text-xs text-slate-600'>{t('Your account on the CalDAV server can only read this calendar, so its events and tasks cannot be changed here.')}</p>}
            </div>

            <div>
              <label className='block text-xs font-medium text-slate-600 mb-1'>{t('Status')}</label>
              <select
                disabled={isReadOnly}
                value={status}
                onChange={(e) => setStatus(e.target.value as EventStatus)}
                className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-brand-500'
              >
                <option value='CONFIRMED'>{t('Confirmed')}</option>
                <option value='TENTATIVE'>{t('Tentative')}</option>
                <option value='CANCELLED'>{t('Cancelled')}</option>
              </select>
            </div>
          </div>

          <div className='space-y-2'>
            <label className='inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer'>
              <input
                type='checkbox'
                disabled={isReadOnly}
                checked={isAllDay}
                onChange={(e) => {
                  setIsAllDay(e.target.checked);
                  if (usesDefaultReminders) setReminders(reminderDefaults.get(accountId)[e.target.checked ? 'allDay' : 'timed']);
                }}
                className='rounded border-slate-300 text-brand-600 focus:ring-brand-500'
              />
              {t('All-day event')}
              <span className='text-slate-400 font-normal'>({timezone})</span>
            </label>

            {isAllDay ? (
              <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                <div>
                  <label className='block text-[11px] font-medium text-slate-500 mb-1'>
                    {t('Start date')}
                  </label>
                  <input
                    type='date'
                    disabled={isReadOnly}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
                  />
                </div>
                <div>
                  <label className='block text-[11px] font-medium text-slate-500 mb-1'>
                    {t('End date')}
                  </label>
                  <input
                    type='date'
                    disabled={isReadOnly}
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
                  />
                </div>
              </div>
            ) : (
              <div className='grid grid-cols-1 sm:grid-cols-2 gap-3'>
                <div>
                  <label className='block text-[11px] font-medium text-slate-500 mb-1'>{t('Start')}</label>
                  <input
                    type='datetime-local'
                    disabled={isReadOnly}
                    value={startDateTime}
                    onChange={(e) => setStartDateTime(e.target.value)}
                    className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
                  />
                </div>
                <div>
                  <label className='block text-[11px] font-medium text-slate-500 mb-1'>{t('End')}</label>
                  <input
                    type='datetime-local'
                    disabled={isReadOnly}
                    value={endDateTime}
                    onChange={(e) => setEndDateTime(e.target.value)}
                    className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
                  />
                </div>
              </div>
            )}
          </div>

          {!(mode === 'edit' && scope === 'this') && (
            <RecurrenceFields
              value={recurrence}
              onChange={setRecurrence}
              disabled={isReadOnly}
              context={ruleContext}
              startDateKey={ruleStartDate}
              timezone={timezone}
              preview={preview}
              checkStart={timeChanged}
            />
          )}

          <div>
            <label className='block text-xs font-medium text-slate-600 mb-1'>
              <span className='inline-flex items-center gap-1'>
                <MapPin className='w-3.5 h-3.5 text-slate-400' />
                {t('Location')}
              </span>
            </label>
            <input
              type='text'
              disabled={isReadOnly}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={t('Add location or meeting link')}
              className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
            />
          </div>

          <div>
            <label className='block text-xs font-medium text-slate-600 mb-1'>{t('Description')}</label>
            <textarea
              rows={3}
              disabled={isReadOnly}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('Add notes')}
              className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-y'
            />
          </div>

          <ReminderFields
            value={reminders}
            otherAlarms={mode === 'edit' ? initialEvent?.otherAlarms ?? 0 : 0}
            disabled={isReadOnly}
            onChange={(value) => {
              setReminders(value);
              setUsesDefaultReminders(false);
            }}
            notifications={notifications}
          />

          {mode === 'edit' && initialEvent && !isReadOnly && (
            <MoveEventFields
              key={initialEvent.objectId}
              targets={writableCalendars.filter((c) => c.id !== initialEvent.calendarId)}
              isRecurring={initialEvent.isRecurring}
              synced={initialEvent.syncStatus === 'synced'}
              disabled={isSaving || isDeleting}
              onMove={handleMove}
            />
          )}

          {combinedError && (
            <div
              role='alert'
              className='rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700'
            >
              {combinedError}
            </div>
          )}

          <div className='flex flex-wrap gap-2 items-center justify-between pt-2 border-t border-slate-100'>
            <div className='flex flex-wrap items-center gap-1'>
              {mode === 'edit' && initialEvent && writableCalendars.length > 0 && (
                <button
                  type='button'
                  onClick={handleDuplicate}
                  disabled={isDeleting || isSaving}
                  className='inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50'
                >
                  <Copy className='w-3.5 h-3.5' />
                  {!initialEvent.isRecurring ? t('Duplicate event')
                    : scope === 'all' ? t('Duplicate series') : t('Duplicate occurrence')}
                </button>
              )}
              {mode === 'edit' && initialEvent && writableCalendars.length > 0 && (
                <button
                  type='button'
                  onClick={handleCopy}
                  disabled={isDeleting || isSaving}
                  className='inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50'
                >
                  <ClipboardCopy className='w-3.5 h-3.5' />
                  {initialEvent.isRecurring ? t('Copy occurrence') : t('Copy event')}
                </button>
              )}
              {mode === 'edit' && !isReadOnly && (
                <button
                  type='button'
                  onClick={handleDeleteClick}
                  disabled={isDeleting || isSaving}
                  className='inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50'
                >
                  {isDeleting ? (
                    <Loader2 className='w-3.5 h-3.5 animate-spin' />
                  ) : (
                    <Trash2 className='w-3.5 h-3.5' />
                  )}
                  {initialEvent?.isRecurring && scope === 'this'
                    ? t('Delete occurrence')
                    : initialEvent?.isRecurring && scope === 'following'
                      ? t('Delete this and following')
                      : t('Delete')}
                </button>
              )}
            </div>

            <div className='flex items-center gap-2'>
              <button
                type='button'
                onClick={requestClose}
                className='px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100'
              >
                {t('Cancel')}
              </button>
              {!isReadOnly && (
                <button
                  type='submit'
                  disabled={isSaving || isDeleting}
                  className='inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-700 text-white disabled:opacity-60'
                >
                  {isSaving && <Loader2 className='w-3.5 h-3.5 animate-spin' />}
                  {mode === 'create' ? t('Create Event') : t('Save Changes')}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
