import { t, tn } from '../../lib/i18n';
import { MAX_REMINDERS } from '@calvora/shared';
import { Bell, X } from 'lucide-react';
import { formatReminder } from '../../lib/reminders';
import type { ReminderNotifications } from '../../hooks/useReminderNotifications';

const PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10_080];

interface ReminderFieldsProps {
  value: number[];
  otherAlarms?: number;
  disabled?: boolean;
  /** Count from a task's due time instead of an event's start. */
  task?: boolean;
  /** Names the group when several are shown together. */
  label?: string;
  /** Adds the switch for showing reminders in this browser. */
  notifications?: ReminderNotifications;
  onChange: (value: number[]) => void;
}

export function ReminderSwitch({ notifications }: { notifications: ReminderNotifications }) {
  return (
    <label className='flex items-start gap-2 text-xs text-slate-700'>
      <input
        type='checkbox'
        checked={notifications.enabled}
        onChange={(e) => notifications.setEnabled(e.target.checked)}
        className='mt-0.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500'
      />
      <span>
        {t('Show notifications for all visible calendars in this browser')}
        <span className='block text-[11px] text-slate-500'>{t('Works only while Calvora is open.')}</span>
        {!notifications.supported && (
          <span className='block text-[11px] text-slate-500'>
            {t('Browser notifications are unavailable here, so reminders appear only inside Calvora.')}
          </span>
        )}
      </span>
    </label>
  );
}

export function ReminderFields({
  value, otherAlarms = 0, disabled = false, task = false, label, notifications, onChange,
}: ReminderFieldsProps) {
  const available = PRESETS.filter((minutes) => !value.includes(minutes));
  return (
    <div className='space-y-2'>
      <span className='flex items-center gap-1 text-xs font-medium text-slate-600'>
        <Bell className='w-3.5 h-3.5 text-slate-400' />
        {label ?? t('Reminders')}
      </span>
      {value.length > 0 && (
        <ul aria-label={label ?? t('Reminders')} className='flex flex-wrap gap-1.5'>
          {value.map((minutes) => (
            <li
              key={minutes}
              className='inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700'
            >
              {formatReminder(minutes, task)}
              {!disabled && (
                <button
                  type='button'
                  aria-label={t('Remove reminder: {label}', { label: formatReminder(minutes, task) })}
                  onClick={() => onChange(value.filter((item) => item !== minutes))}
                  className='rounded p-0.5 text-slate-500 hover:bg-slate-100'
                >
                  <X className='w-3 h-3' />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && value.length < MAX_REMINDERS && available.length > 0 && (
        <select
          aria-label={label ? `${t('Add reminder')}: ${label}` : t('Add reminder')}
          value=''
          onChange={(e) => {
            if (e.target.value === '') return;
            onChange([...value, Number(e.target.value)].sort((a, b) => a - b));
          }}
          className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500'
        >
          <option value=''>{t('Add a reminder')}</option>
          {available.map((minutes) => (
            <option key={minutes} value={minutes}>
              {formatReminder(minutes, task)}
            </option>
          ))}
        </select>
      )}
      {notifications && <ReminderSwitch notifications={notifications} />}
      {otherAlarms > 0 && (
        <p className='text-[11px] text-slate-500'>
          {tn('other alarms', otherAlarms)}
        </p>
      )}
    </div>
  );
}
