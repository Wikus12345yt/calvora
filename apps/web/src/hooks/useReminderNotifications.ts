import { getLanguage, t } from '../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { useEventsQuery } from '../api/queries';
import { findDueReminders } from '../lib/notifications';
import { useDisplayPreferences } from '../lib/preferences';

const CHECK_MS = 15_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface ReminderNotifications {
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

/** Shows reminders for visible calendars while this page is open. The choice is per account and browser. */
export function useReminderNotifications(
  accountId: string,
  timezone: string,
  calendarIds: string[],
  onError: (message: string) => void,
): ReminderNotifications {
  const { timeFormat } = useDisplayPreferences();
  const key = `calvora-notifications:${accountId}`;
  const supported = isSupported();
  const [wanted, setWanted] = useState(() => readPreference(key));
  const enabled = supported && wanted && Notification.permission === 'granted';

  // Move the query window hourly. It covers the longest supported reminder, four weeks.
  const [hour, setHour] = useState(() => Math.floor(Date.now() / HOUR_MS));
  const query = useEventsQuery(
    new Date(hour * HOUR_MS - DAY_MS).toISOString(),
    new Date(hour * HOUR_MS + 30 * DAY_MS).toISOString(),
    timezone,
    enabled ? calendarIds : [],
  );
  const occurrences = calendarIds.length > 0 ? query.data?.occurrences : undefined;
  const latest = useRef({ occurrences, timezone, timeFormat, onError });
  latest.current = { occurrences, timezone, timeFormat, onError };

  useEffect(() => {
    if (!enabled) return;
    let previousCheck = Date.now();
    const check = () => {
      const now = Date.now();
      setHour(Math.floor(now / HOUR_MS));
      const current = latest.current;
      if (!current.occurrences) return;
      const due = findDueReminders(current.occurrences, previousCheck, now, current.timezone);
      previousCheck = now;
      for (const { tag, occurrence, startMs } of due) {
        const when = new Intl.DateTimeFormat(getLanguage() === 'pl' ? 'pl-PL' : undefined, {
          dateStyle: 'medium',
          ...(occurrence.isAllDay ? {} : { timeStyle: 'short' as const }),
          ...(occurrence.isAllDay ? {} : { hour12: current.timeFormat === '12h' }),
          timeZone: current.timezone,
        }).format(startMs);
        try {
          // The same tag in several tabs replaces the notification instead of repeating it.
          const notification = new Notification(occurrence.summary || t('Untitled event'), {
            tag, body: when, icon: '/assets/calvora.svg',
          });
          notification.onclick = () => {
            window.focus();
            notification.close();
          };
        } catch {
          // Some mobile browsers expose the API but do not allow pages to show notifications.
          savePreference(key, false);
          setWanted(false);
          current.onError(t('This browser cannot show reminder notifications.'));
          return;
        }
      }
    };
    const timer = window.setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [enabled, key]);

  const setEnabled = async (next: boolean) => {
    if (next) {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        onError(t('Notifications are blocked. Allow them for this site in your browser settings.'));
        return;
      }
    }
    savePreference(key, next);
    setWanted(next);
  };

  return { supported, enabled, setEnabled: (next) => void setEnabled(next) };
}
