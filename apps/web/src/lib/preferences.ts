import { useSyncExternalStore } from 'react';
import type { TimeFormat, WeekStart } from './datetime';

export interface DisplayPreferences {
  weekStart: WeekStart;
  timeFormat: TimeFormat;
}

const KEY = 'calvora-display';
const DEFAULTS: DisplayPreferences = { weekStart: 0, timeFormat: '24h' };
const listeners = new Set<() => void>();

/** Ignore damaged or unknown stored values instead of passing them to date calculations. */
export function parsePreferences(raw: string | null): DisplayPreferences {
  try {
    const value = JSON.parse(raw ?? '{}') as Partial<DisplayPreferences> | null;
    return {
      weekStart: value?.weekStart === 5 || value?.weekStart === 6 ? value.weekStart : DEFAULTS.weekStart,
      timeFormat: value?.timeFormat === '12h' ? '12h' : DEFAULTS.timeFormat,
    };
  } catch {
    return DEFAULTS;
  }
}

function read(): DisplayPreferences {
  try {
    return parsePreferences(localStorage.getItem(KEY));
  } catch {
    return DEFAULTS;
  }
}

let current: DisplayPreferences | undefined;
const getSnapshot = () => (current ??= read());

function emit() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== null && event.key !== KEY && !event.key.startsWith(CALENDARS_KEY)) return;
  current = read();
  calendarPreferences.clear();
  emit();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export function updateDisplayPreferences(patch: Partial<DisplayPreferences>) {
  current = { ...getSnapshot(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // The choice still applies until this page closes.
  }
  emit();
}

/** Display choices for this browser, shared by all components and open tabs. */
export function useDisplayPreferences(): DisplayPreferences {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** A calendar belongs to at most one group. */
export interface CalendarGroup {
  id: string;
  name: string;
  collapsed: boolean;
  calendarIds: string[];
}

/** Calendar choices of one account in this browser. */
export interface CalendarPreferences {
  order: string[];
  groups: CalendarGroup[];
  eventCalendarId: string | null;
  taskCalendarId: string | null;
  /** Visibility before "show only", or null when there is nothing to return to. */
  previousVisibility: Record<string, boolean> | null;
}

const CALENDARS_KEY = 'calvora-calendars:';
const calendarPreferences = new Map<string, CalendarPreferences>();

const id = (item: unknown) => (typeof item === 'string' && item ? item : null);
const idList = (value: unknown) =>
  (Array.isArray(value) ? [...new Set(value.filter((item) => id(item) !== null) as string[])] : []);

function parseGroups(value: unknown): CalendarGroup[] {
  const groups: CalendarGroup[] = [];
  for (const item of Array.isArray(value) ? value as Array<Partial<CalendarGroup> | null> : []) {
    const groupId = id(item?.id);
    const name = id(item?.name)?.trim();
    if (!groupId || !name || groups.some((group) => group.id === groupId)) continue;
    groups.push({
      id: groupId,
      name,
      collapsed: item?.collapsed === true,
      calendarIds: idList(item?.calendarIds).filter((calendarId) => !groups.some((group) => group.calendarIds.includes(calendarId))),
    });
  }
  return groups;
}

export function parseCalendarPreferences(raw: string | null): CalendarPreferences {
  let value: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (parsed && typeof parsed === 'object') value = parsed as Record<string, unknown>;
  } catch {
    // Damaged values are replaced by the next change.
  }
  const previous = value.previousVisibility;
  return {
    order: idList(value.order),
    groups: parseGroups(value.groups),
    eventCalendarId: id(value.eventCalendarId),
    taskCalendarId: id(value.taskCalendarId),
    previousVisibility: previous && typeof previous === 'object' && !Array.isArray(previous) &&
      Object.values(previous).every((item) => typeof item === 'boolean')
      ? previous as Record<string, boolean> : null,
  };
}

export function getCalendarPreferences(accountId: string): CalendarPreferences {
  let value = calendarPreferences.get(accountId);
  if (!value) {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(CALENDARS_KEY + accountId);
    } catch {
      // Storage can be disabled in private browsing.
    }
    value = parseCalendarPreferences(raw);
    calendarPreferences.set(accountId, value);
  }
  return value;
}

export function updateCalendarPreferences(accountId: string, patch: Partial<CalendarPreferences>) {
  const next = { ...getCalendarPreferences(accountId), ...patch };
  calendarPreferences.set(accountId, next);
  try {
    localStorage.setItem(CALENDARS_KEY + accountId, JSON.stringify(next));
  } catch {
    // The choice still applies until this page closes.
  }
  emit();
}

export function useCalendarPreferences(accountId: string): CalendarPreferences {
  return useSyncExternalStore(subscribe, () => getCalendarPreferences(accountId));
}

/** Calendars without a saved position keep the server order after the arranged ones. */
export function orderCalendars<T extends { id: string }>(calendars: T[], order: string[]): T[] {
  const position = (calendar: T) => (order.includes(calendar.id) ? order.indexOf(calendar.id) : order.length);
  return [...calendars].sort((a, b) => position(a) - position(b));
}

/**
 * New items go to the first suitable calendar of a list. When the default disappears or
 * becomes read-only, the next suitable one is used.
 */
export function withDefaultFirst<T extends { id: string }>(calendars: T[], defaultId: string | null): T[] {
  return defaultId === null ? calendars : orderCalendars(calendars, [defaultId]);
}

/** New order of all calendars after moving one up (-1) or down (1). */
export function moveCalendar(calendars: Array<{ id: string }>, id: string, delta: -1 | 1): string[] {
  const order = calendars.map((calendar) => calendar.id);
  const from = order.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return order;
  [order[from], order[to]] = [order[to]!, order[from]!];
  return order;
}

/** Calendars by group, then the rest. Without groups there is one section with all calendars. */
export function calendarSections<T extends { id: string }>(
  calendars: T[], groups: CalendarGroup[],
): Array<{ group: CalendarGroup | null; calendars: T[] }> {
  const sections = groups.map((group) => ({
    group, calendars: calendars.filter(({ id }) => group.calendarIds.includes(id)),
  }));
  const rest = calendars.filter(({ id }) => !groups.some((group) => group.calendarIds.includes(id)));
  return rest.length > 0 || groups.length === 0 ? [...sections, { group: null, calendars: rest }] : sections;
}

/** Puts a calendar in one group, or in none, and opens that group. Forgets calendars that no longer exist. */
export function assignToGroup(
  groups: CalendarGroup[], calendars: Array<{ id: string }>, calendarId: string, groupId: string | null,
): CalendarGroup[] {
  return groups.map((group) => {
    const calendarIds = group.calendarIds.filter((id) => id !== calendarId && calendars.some((cal) => cal.id === id));
    return group.id === groupId
      ? { ...group, collapsed: false, calendarIds: [...calendarIds, calendarId] }
      : { ...group, calendarIds };
  });
}

type Visibility = Record<string, boolean>;
type VisibleCalendar = { id: string; visible: boolean };

/** Only the calendars whose visibility must change. Calendars missing from the target stay as they are. */
export function visibilityChanges(calendars: VisibleCalendar[], target: Visibility): Visibility {
  return Object.fromEntries(calendars
    .filter(({ id, visible }) => target[id] !== undefined && target[id] !== visible)
    .map(({ id }) => [id, target[id]!]));
}

/** What "show only" should return to. Switching straight to another single calendar keeps the older state. */
export function visibilityToRestore(calendars: VisibleCalendar[], previous: Visibility | null): Visibility {
  if (previous && calendars.filter((calendar) => calendar.visible).length === 1) return previous;
  return Object.fromEntries(calendars.map(({ id, visible }) => [id, visible]));
}
