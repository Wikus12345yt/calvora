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
  if (event.key !== KEY && event.key !== null) return;
  current = read();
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
