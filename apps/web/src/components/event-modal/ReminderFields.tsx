import { MAX_REMINDERS } from '@calvora/shared';
import { Bell, X } from 'lucide-react';
import { formatReminder } from '../../lib/reminders';
import type { ReminderNotifications } from '../../hooks/useReminderNotifications';

const PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10_080];

interface ReminderFieldsProps {
  value: number[];
  otherAlarms: number;
  disabled: boolean;
  notifications: ReminderNotifications;
  onChange: (value: number[]) => void;
}

export function ReminderFields({ value, otherAlarms, disabled, notifications, onChange }: ReminderFieldsProps) {
  const available = PRESETS.filter((minutes) => !value.includes(minutes));
  return (
    <div className='space-y-2'>
      <span className='flex items-center gap-1 text-xs font-medium text-slate-600'>
        <Bell className='w-3.5 h-3.5 text-slate-400' />
        Reminders
      </span>
      {value.length > 0 && (
        <ul aria-label='Reminders' className='flex flex-wrap gap-1.5'>
          {value.map((minutes) => (
            <li
              key={minutes}
              className='inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700'
            >
              {formatReminder(minutes)}
              {!disabled && (
                <button
                  type='button'
                  aria-label={`Remove reminder: ${formatReminder(minutes)}`}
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
          aria-label='Add reminder'
          value=''
          onChange={(e) => {
            if (e.target.value === '') return;
            onChange([...value, Number(e.target.value)].sort((a, b) => a - b));
          }}
          className='w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500'
        >
          <option value=''>Add a reminder</option>
          {available.map((minutes) => (
            <option key={minutes} value={minutes}>
              {formatReminder(minutes)}
            </option>
          ))}
        </select>
      )}
      {notifications.supported ? (
        <label className='flex items-start gap-2 text-xs text-slate-700'>
          <input
            type='checkbox'
            checked={notifications.enabled}
            onChange={(e) => notifications.setEnabled(e.target.checked)}
            className='mt-0.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500'
          />
          <span>
            Show notifications for all visible calendars in this browser
            <span className='block text-[11px] text-slate-500'>Works only while Calvora is open.</span>
          </span>
        </label>
      ) : (
        <p className='text-[11px] text-slate-500'>
          Browser notifications need HTTPS and a supported browser. Reminders are still saved to the calendar.
        </p>
      )}
      {otherAlarms > 0 && (
        <p className='text-[11px] text-slate-500'>
          {otherAlarms === 1
            ? '1 other alarm was set in another app. Calvora keeps it unchanged.'
            : `${otherAlarms} other alarms were set in another app. Calvora keeps them unchanged.`}
        </p>
      )}
    </div>
  );
}
