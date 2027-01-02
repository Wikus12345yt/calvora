import { t } from '../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import type { CalendarDto } from '@calvora/shared';
import { useEventsQuery, useTodosQuery } from '../api/queries';
import { eventItems, findDueReminders, formatReminderTime, taskItems, type DueReminder } from '../lib/notifications';
import { useDisplayPreferences } from '../lib/preferences';
import { advanceReminders, reminderHistory, type ReminderEntry } from '../lib/reminder-history';

const CHECK_MS = 15_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface ReminderNotifications {
  accountId: string;
  /** False when reminders can only appear inside the page. */
  supported: boolean;
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

function isSupported() {
  return window.isSecureContext && 'Notification' in window;
}

function readPreference(key: string) {
  try {
    return localStorage.getItem(key) === 'on';
  } catch {
    return false;
  }
}

function savePreference(key: string, enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(key, 'on');
    else localStorage.removeItem(key);
  } catch {
    // The choice still applies until this page closes.
  }
}

/**
 * Shows reminders of events and open tasks in visible calendars while this page is open, in the page and,
 * when the browser allows it, as notifications. The choice is per account and browser.
 */
export function useReminderNotifications(
  accountId: string,
  timezone: string,
  calendars: CalendarDto[],
  onError: (message: string) => void,
): ReminderNotifications {
  const { timeFormat } = useDisplayPreferences();
  const key = `calvora-notifications:${accountId}`;
  const [enabled, setEnabledState] = useState(() => readPreference(key));
  // Some mobile browsers expose the API but do not allow pages to show notifications.
  const [broken, setBroken] = useState(false);
  const supported = isSupported() && !broken && Notification.permission !== 'denied' &&
    (!enabled || Notification.permission === 'granted');

  // Move the query window hourly. It covers the longest supported reminder, four weeks.
  const [hour, setHour] = useState(() => Math.floor(Date.now() / HOUR_MS));
  const eventCalendarIds = calendars.filter((c) => c.visible && c.supportsVevent).map((c) => c.id);
  const eventsQuery = useEventsQuery(
    new Date(hour * HOUR_MS - DAY_MS).toISOString(),
    new Date(hour * HOUR_MS + 30 * DAY_MS).toISOString(),
    timezone,
    enabled ? eventCalendarIds : [],
  );
  const todosQuery = useTodosQuery();
  // A write paused offline can wait for hours and must not hold reminders back.
  const saving = useIsMutating({ predicate: (mutation) => !mutation.state.isPaused }) > 0;
  // Optimistic and placeholder data must neither close a snooze nor hide a due reminder, so wait for the server's.
  const todos = saving || todosQuery.isFetching ? undefined : todosQuery.data?.todos;
  const occurrences = saving || calendars.length === 0 ? undefined
    : eventCalendarIds.length === 0 ? []
    : eventsQuery.isFetching || eventsQuery.isPlaceholderData ? undefined : eventsQuery.data?.occurrences;

  const since = useRef({ events: 0, tasks: 0 });
  const check = () => {
    const now = Date.now();
    setHour(Math.floor(now / HOUR_MS));
    const hiddenCalendarIds = calendars.filter((c) => !c.visible).map((c) => c.id);
    const events = occurrences ? eventItems(occurrences) : null;
    const tasks = todos && calendars.length > 0
      ? taskItems(todos).filter((task) => !hiddenCalendarIds.includes(task.calendarId)) : null;
    const due: DueReminder[] = [];
    if (events) {
      due.push(...findDueReminders(events, since.current.events, now, timezone));
      since.current.events = now;
    }
    if (tasks) {
      due.push(...findDueReminders(tasks, since.current.tasks, now, timezone));
      since.current.tasks = now;
    }
    let fired: Array<{ tag: string; entry: ReminderEntry }> = [];
    reminderHistory.update(accountId, (entries) => {
      const result = advanceReminders(entries, due, { events, tasks, hiddenCalendarIds }, now);
      fired = result.fired;
      return result.entries;
    });
    if (!supported) return;
    for (const { tag, entry } of fired) {
      const when = formatReminderTime(entry.start, timezone, timeFormat);
      const isTask = entry.itemId.startsWith('task:');
      try {
        // The same tag in several tabs replaces the notification instead of repeating it.
        const notification = new Notification(entry.title || t('Untitled event'), {
          tag, body: isTask ? t('Due {date}', { date: when }) : when, icon: '/assets/calvora.svg',
        });
        notification.onclick = () => {
          window.focus();
          notification.close();
        };
      } catch {
        setBroken(true);
        onError(t('This browser cannot show reminder notifications.'));
        return;
      }
    }
  };
  const latest = useRef(check);
  latest.current = check;

  useEffect(() => {
    if (!enabled) return;
    since.current = { events: Date.now(), tasks: Date.now() };
    const run = () => latest.current();
    const timer = window.setInterval(run, CHECK_MS);
    document.addEventListener('visibilitychange', run);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, [enabled]);

  // A check skipped while loading or saving must not wait for the next tick.
  useEffect(() => {
    if (enabled) latest.current();
  }, [enabled, occurrences === undefined, todos === undefined]);

  const setEnabled = async (next: boolean) => {
    if (next && isSupported() && await Notification.requestPermission() !== 'granted') {
      onError(t('Notifications are blocked. Allow them for this site in your browser settings.'));
    }
    savePreference(key, next);
    setEnabledState(next);
  };

  return { accountId, supported, enabled, setEnabled: (next) => void setEnabled(next) };
}
