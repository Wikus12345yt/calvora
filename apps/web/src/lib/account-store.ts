import { useSyncExternalStore } from 'react';

/** A value kept per account in this browser and shared by open tabs. The parser must accept damaged input. */
export function accountStore<T>(prefix: string, parse: (raw: string | null) => T) {
  const cache = new Map<string, T>();
  const listeners = new Set<() => void>();
  // Without working storage the value lives until this page closes.
  let persistent = true;

  const emit = () => listeners.forEach((listener) => listener());
  const read = (accountId: string): T => {
    if (persistent) {
      try {
        return parse(localStorage.getItem(prefix + accountId));
      } catch {
        persistent = false;
      }
    }
    return cache.get(accountId) ?? parse(null);
  };
  const get = (accountId: string): T => {
    if (!cache.has(accountId)) cache.set(accountId, read(accountId));
    return cache.get(accountId)!;
  };
  const onStorage = (event: StorageEvent) => {
    if (!persistent || (event.key !== null && !event.key.startsWith(prefix))) return;
    cache.clear();
    emit();
  };
  const subscribe = (listener: () => void) => {
    if (listeners.size === 0) window.addEventListener('storage', onStorage);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) window.removeEventListener('storage', onStorage);
    };
  };

  return {
    get,
    use: (accountId: string): T => useSyncExternalStore(subscribe, () => get(accountId)),
    /** Starts from the stored value, which another tab may have just changed. */
    update(accountId: string, change: (value: T) => T) {
      const before = read(accountId);
      const next = change(before);
      if (next === before) return;
      cache.set(accountId, next);
      if (persistent) {
        try {
          localStorage.setItem(prefix + accountId, JSON.stringify(next));
        } catch {
          persistent = false;
        }
      }
      emit();
    },
    clear(accountId: string) {
      cache.delete(accountId);
      try {
        localStorage.removeItem(prefix + accountId);
      } catch {
        // Nothing was stored.
      }
      emit();
    },
  };
}
