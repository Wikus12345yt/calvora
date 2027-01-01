import { t, tn } from '../lib/i18n';
import { useEffect, useRef } from 'react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import type { ConflictDto, SyncResultDto, TriggerSyncRequest } from '@calvora/shared';
import { ApiClientError, type AuthSessionPayload } from '../api/client';
import { queryKeys, useSyncMutation } from '../api/queries';

const INTERVAL_MS = 2 * 60_000;
const COOLDOWN_MS = 30_000;
type ShowNotice = (kind: 'info' | 'error', message: string) => void;

export function startAutoSync(
  qc: QueryClient,
  sessionId: string,
  sync: (request: TriggerSyncRequest) => Promise<SyncResultDto>,
  showNotice: ShowNotice,
) {
  const session = () => qc.getQueryData<AuthSessionPayload | null>(queryKeys.session);
  const conflictKeys = () => qc.getQueryData<{ conflicts: ConflictDto[] }>(queryKeys.conflicts)
    ?.conflicts.map((c) => `${c.objectId}:${c.detectedAt}`) ?? [];
  let stopped = false;
  let inFlight = false;
  let lastFinished = Math.min(Date.now(), session()?.account.lastSyncAt ?? -Infinity);
  let lastError: string | undefined;
  let unconfirmedConflicts = 0;
  const isCurrent = () => !stopped && session()?.session.id === sessionId;

  async function run(manual: boolean) {
    const current = session();
    if (!current || !isCurrent() || inFlight || document.visibilityState !== 'visible' || !navigator.onLine) return;
    // Explicit clicks bypass the automatic cooldown, but also start a new one.
    if (!manual && (qc.isMutating() || Date.now() - lastFinished < COOLDOWN_MS)) return;
    if (current.account.lastSyncStatus === 'syncing' || current.session.expiresAt <= Date.now()) {
      // A cached status from another tab must not disable sync indefinitely.
      void qc.invalidateQueries({ queryKey: queryKeys.session });
      return;
    }

    const known = new Set(conflictKeys());
    inFlight = true;
    try {
      const result = await sync({ forceFull: false });
      if (!isCurrent()) return;
      lastError = undefined;
      const refreshed = conflictKeys();
      const count = result.conflictsCount;
      const hasNew = count > Math.max(known.size, unconfirmedConflicts) ||
        (!unconfirmedConflicts && refreshed.some((key) => !known.has(key)));
      // If the conflict list couldn't refresh, announce an increased total just once.
      unconfirmedConflicts = refreshed.length === count ? 0 : count;
      if (count > 0 && (manual || hasNew)) {
        showNotice('error', tn('sync conflicts', count));
      } else if (manual) {
        showNotice('info', `${tn('synced calendars', result.syncedCalendars)} (${t('{count} updated', { count: result.updatedObjects })}).`);
      }
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof ApiClientError && err.code === 'UNAUTHORIZED') {
        void qc.invalidateQueries({ queryKey: queryKeys.session });
        return;
      }
      if (!manual && !navigator.onLine) return;
      const message = err instanceof Error ? err.message : t('Unexpected error occurred.');
      if (manual || message !== lastError) showNotice('error', t('Sync failed: {error}', { error: message }));
      lastError = message;
    } finally {
      lastFinished = Date.now();
      inFlight = false;
    }
  }

  const auto = () => void run(false);
  const timer = setInterval(auto, INTERVAL_MS);
  document.addEventListener('visibilitychange', auto);
  window.addEventListener('online', auto);
  return {
    manual: () => void run(true),
    stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', auto);
      window.removeEventListener('online', auto);
    },
  };
}

export function useAutoSync(sessionId: string | undefined, showNotice: ShowNotice) {
  const qc = useQueryClient();
  const { mutateAsync, isPending } = useSyncMutation();
  const manual = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    const schedule = startAutoSync(qc, sessionId, mutateAsync, showNotice);
    manual.current = schedule.manual;
    return () => {
      manual.current = null;
      schedule.stop();
    };
  }, [qc, sessionId, mutateAsync, showNotice]);

  return { isSyncing: isPending, handleSync: () => manual.current?.() };
}
