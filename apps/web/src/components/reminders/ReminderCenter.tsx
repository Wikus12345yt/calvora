import { t } from '../../lib/i18n';
import { useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import type { ReminderNotifications } from '../../hooks/useReminderNotifications';
import { formatReminderTime } from '../../lib/notifications';
import { useDisplayPreferences } from '../../lib/preferences';
import { reminderDefaults, type ReminderDefaults } from '../../lib/reminder-defaults';
import {
  clearReminderHistory, dismissReminder, reminderHistory, SNOOZE_MINUTES, snoozeReminder, type ReminderEntry,
} from '../../lib/reminder-history';
import { ReminderFields, ReminderSwitch } from '../event-modal/ReminderFields';

const DEFAULT_LABELS = { timed: 'Timed events', allDay: 'All-day events', task: 'Tasks' } as const;
const button = 'rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100';
const heading = 'text-xs font-semibold text-slate-700';

interface ReminderCenterProps {
  notifications: ReminderNotifications;
  timezone: string;
}

/** Bell button and a non-modal panel. The panel opens by itself while reminders wait, without taking focus. */
export function ReminderCenter({ notifications, timezone }: ReminderCenterProps) {
  const { accountId } = notifications;
  const { timeFormat } = useDisplayPreferences();
  const entries = reminderHistory.use(accountId);
  const defaults = reminderDefaults.use(accountId);
  const [open, setOpen] = useState(false);
  const bell = useRef<HTMLButtonElement>(null);

  const waiting = entries.filter((entry) => entry.doneAt === null && entry.snoozedUntil === null);
  const snoozed = entries.filter((entry) => entry.doneAt === null && entry.snoozedUntil !== null);
  const history = entries.filter((entry) => entry.doneAt !== null);
  const title = (entry: ReminderEntry) => entry.title || t('(Untitled)');
  const time = (value: number | string) => formatReminderTime(value, timezone, timeFormat);
  const describe = (entry: ReminderEntry) => `${title(entry)} · ${time(entry.start)}`;
  const close = () => {
    setOpen(false);
    bell.current?.focus();
  };

  return (
    <>
      <button ref={bell} type='button' aria-expanded={open} title={t('Reminder center')} onClick={() => setOpen(!open)}
        aria-label={waiting.length > 0 ? t('Reminder center ({count} waiting)', { count: waiting.length }) : t('Reminder center')}
        className='relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100'>
        <Bell className='h-[18px] w-[18px]' />
        {waiting.length > 0 && (
          <span className='absolute -right-0.5 -top-1 rounded-full bg-amber-100 px-1 text-[10px] font-semibold text-amber-800'>
            {waiting.length}
          </span>
        )}
      </button>
      {/* Present before the first reminder, so screen readers announce additions. */}
      <div aria-live='polite' aria-relevant='additions' className='sr-only'>
        {waiting.map((entry) => (
          <p key={`${entry.id}:${entry.firedAt}`}>{t('Reminder: {title}', { title: describe(entry) })}</p>
        ))}
      </div>
      {(open || waiting.length > 0) && (
        <section aria-label={t('Reminder center')}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) close();
          }}
          className='fixed bottom-16 right-2 z-40 max-h-[70dvh] w-80 max-w-[calc(100vw-1rem)] space-y-3 overflow-y-auto break-words rounded-xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl sm:bottom-3'>
          <div className='flex items-center justify-between'>
            <h2 className='text-sm font-semibold'>{t('Reminders')}</h2>
            {open && (
              <button type='button' aria-label={t('Close reminder center')} onClick={close}
                className='rounded-lg p-1.5 text-slate-600 hover:bg-slate-100'>
                <X className='h-4 w-4' />
              </button>
            )}
          </div>

          {waiting.length > 0 && (
            <ul aria-label={t('Waiting reminders')} className='space-y-2'>
              {waiting.map((entry) => (
                <li key={entry.id} className='space-y-1.5 rounded-lg border border-amber-200 bg-amber-50 p-2'>
                  <p className='text-xs font-medium'>{describe(entry)}</p>
                  <div className='flex flex-wrap items-center gap-1'>
                    <span aria-hidden='true' className='text-[11px] text-slate-600'>{t('Snooze')}</span>
                    {SNOOZE_MINUTES.map((minutes) => (
                      <button key={minutes} type='button' className={button + ' bg-white'}
                        aria-label={t('Snooze for {minutes} min: {title}', { minutes, title: title(entry) })}
                        onClick={() => snoozeReminder(accountId, entry.id, minutes)}>
                        {t('{minutes} min', { minutes })}
                      </button>
                    ))}
                    <button type='button' className={button + ' ml-auto bg-white'}
                      aria-label={t('Dismiss: {title}', { title: title(entry) })}
                      onClick={() => dismissReminder(accountId, entry.id)}>
                      {t('Dismiss')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {open && snoozed.length > 0 && (
            <div className='space-y-1'>
              <h3 className={heading}>{t('Snoozed')}</h3>
              <ul aria-label={t('Snoozed')} className='space-y-1'>
                {snoozed.map((entry) => (
                  <li key={entry.id} className='flex items-start justify-between gap-2 text-xs text-slate-700'>
                    <span className='min-w-0'>
                      {describe(entry)}
                      <span className='block text-[11px] text-slate-500'>
                        {t('Returns {time}', { time: time(entry.snoozedUntil!) })}
                      </span>
                    </span>
                    <button type='button' className={button} aria-label={t('Dismiss: {title}', { title: title(entry) })}
                      onClick={() => dismissReminder(accountId, entry.id)}>
                      {t('Dismiss')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className='text-[11px] text-slate-500'>{t('Reminders and snoozes work only while Calvora is open.')}</p>

          {open && (
            <>
              <ReminderSwitch notifications={notifications} />
              <details className='space-y-3'>
                <summary className={heading + ' cursor-pointer'}>{t('Default reminders')}</summary>
                <p className='text-[11px] text-slate-500'>
                  {t('Filled in for new items in this browser. Existing items do not change.')}
                </p>
                {(Object.keys(DEFAULT_LABELS) as Array<keyof ReminderDefaults>).map((kind) => (
                  <ReminderFields key={kind} label={t(DEFAULT_LABELS[kind])} task={kind === 'task'} value={defaults[kind]}
                    onChange={(value) => reminderDefaults.update(accountId, (current) => ({ ...current, [kind]: value }))} />
                ))}
              </details>
              <div className='space-y-1'>
                <div className='flex items-center justify-between gap-2'>
                  <h3 className={heading}>{t('Reminder history')}</h3>
                  {history.length > 0 && (
                    <button type='button' className={button} onClick={() => clearReminderHistory(accountId)}>
                      {t('Clear history')}
                    </button>
                  )}
                </div>
                {history.length === 0 ? (
                  <p className='text-xs text-slate-500'>{t('No past reminders.')}</p>
                ) : (
                  <ul aria-label={t('Reminder history')} className='space-y-1'>
                    {history.map((entry) => (
                      <li key={entry.id} className='text-xs text-slate-700'>
                        {describe(entry)}
                        <span className='block text-[11px] text-slate-500'>
                          {t('Reminded {time}', { time: time(entry.firedAt) })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
