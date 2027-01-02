import { accountStore } from './account-store';
import type { DueReminder, ReminderItem } from './notifications';

export const MAX_ENTRIES = 50;
export const SNOOZE_MINUTES = [5, 10, 30] as const;

/** A reminder that fired: waiting, snoozed, or done once doneAt is set. */
export interface ReminderEntry {
  id: string;
  itemId: string;
  calendarId: string;
  title: string;
  /** UTC milliseconds, or the date of an all-day item. */
  start: number | string;
  firedAt: number;
  snoozedUntil: number | null;
  doneAt: number | null;
}

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && !Number.isNaN(new Date(value).getTime());

function isEntry(value: unknown): value is ReminderEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return [entry.id, entry.itemId, entry.calendarId, entry.title].every((item) => typeof item === 'string') &&
    (isTime(entry.start) || (typeof entry.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.start) &&
      !Number.isNaN(Date.parse(entry.start)))) &&
    isTime(entry.firedAt) && (entry.snoozedUntil === null || isTime(entry.snoozedUntil)) &&
    (entry.doneAt === null || isTime(entry.doneAt));
}

/** Newest first. Finished reminders are forgotten before waiting ones. */
function bound(entries: ReminderEntry[]): ReminderEntry[] {
  return [...entries].sort((a, b) =>
    Number(a.doneAt !== null) - Number(b.doneAt !== null) || b.firedAt - a.firedAt).slice(0, MAX_ENTRIES);
}

export function parseReminderHistory(raw: string | null): ReminderEntry[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(value)) return [];
    return bound([...new Map(value.filter(isEntry).map((entry) => [entry.id, entry])).values()]);
  } catch {
    return [];
  }
}

export const reminderHistory = accountStore('calvora-reminders:', parseReminderHistory);

export interface ReminderSources {
  /** Current items of visible calendars, or null while they are loading or changing. */
  events: ReminderItem[] | null;
  tasks: ReminderItem[] | null;
  /** A hidden calendar's items are unknown, so their snoozes wait. */
  hiddenCalendarIds: string[];
}

/** Adds due reminders, wakes snoozed ones and closes those whose item was deleted, finished or moved. */
export function advanceReminders(entries: ReminderEntry[], due: DueReminder[], sources: ReminderSources, now: number) {
  const fired: Array<{ tag: string; entry: ReminderEntry }> = [];
  let changed = false;
  const next = entries.map((entry) => {
    const items = entry.itemId.startsWith('task:') ? sources.tasks : sources.events;
    if (entry.doneAt !== null || !items || sources.hiddenCalendarIds.includes(entry.calendarId)) return entry;
    const item = items.find(({ id, start }) => id === entry.itemId && start === entry.start);
    if (item && (entry.snoozedUntil === null || entry.snoozedUntil > now)) return entry;
    changed = true;
    if (!item) return { ...entry, snoozedUntil: null, doneAt: now };
    const again = { ...entry, title: item.title, snoozedUntil: null, firedAt: now };
    // A new tag, because browsers replace a notification with the same tag silently.
    fired.push({ tag: `${entry.id}:${entry.snoozedUntil}`, entry: again });
    return again;
  });
  for (const { tag, item } of due) {
    // Another tab may have handled it already.
    if (next.some((entry) => entry.id === tag)) continue;
    const { id: itemId, calendarId, title, start } = item;
    const entry = { id: tag, itemId, calendarId, title, start, firedAt: now, snoozedUntil: null, doneAt: null };
    changed = true;
    next.push(entry);
    fired.push({ tag, entry });
  }
  return { entries: changed ? bound(next) : entries, fired };
}

function patchWaiting(accountId: string, id: string, patch: Partial<ReminderEntry>) {
  reminderHistory.update(accountId, (entries) =>
    entries.map((entry) => (entry.id === id && entry.doneAt === null ? { ...entry, ...patch } : entry)));
}

export const snoozeReminder = (accountId: string, id: string, minutes: number) =>
  patchWaiting(accountId, id, { snoozedUntil: Date.now() + minutes * 60_000 });

export const dismissReminder = (accountId: string, id: string) =>
  patchWaiting(accountId, id, { snoozedUntil: null, doneAt: Date.now() });

/** Waiting and snoozed reminders stay. */
export const clearReminderHistory = (accountId: string) =>
  reminderHistory.update(accountId, (entries) => entries.filter((entry) => entry.doneAt === null));
