import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, syncApi } from '../api/client';
import { queryKeys, syncMutationOptions } from '../api/queries';
import { startAutoSync } from './useAutoSync';

const session = {
  session: { id: 's1', expiresAt: 3_600_000 },
  account: { lastSyncStatus: 'ok', lastSyncAt: null },
};
const result = {
  syncedCalendars: 2, updatedObjects: 3, deletedObjects: 0,
  conflictsCount: 0, syncedAt: 0, durationMs: 1,
};
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const online = () => window.dispatchEvent(new Event('online'));
const visibility = () => document.dispatchEvent(new Event('visibilitychange'));

function setup(lastSyncAt: number | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(queryKeys.session, { ...session, account: { ...session.account, lastSyncAt } });
  const trigger = vi.spyOn(syncApi, 'trigger').mockResolvedValue(result);
  const mutation = new MutationObserver(qc, syncMutationOptions(qc));
  const notice = vi.fn();
  const schedule = startAutoSync(qc, 's1', mutation.mutate, notice);
  return { ...schedule, qc, trigger, notice };
}

describe('background sync', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('runs quietly every two minutes and invalidates the calendar views', async () => {
    const { qc, trigger, notice } = setup();
    const keys = [queryKeys.calendars, queryKeys.events('a', 'b', 'UTC', '1'), queryKeys.todos('all'), queryKeys.conflicts];
    for (const key of keys) qc.setQueryData(key, { conflicts: [] });
    await advance(119_999);
    expect(trigger).not.toHaveBeenCalled();
    await advance(1);
    expect(trigger).toHaveBeenCalledExactlyOnceWith({ forceFull: false });
    for (const key of [queryKeys.session, ...keys]) expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    await advance(120_000);
    expect(trigger).toHaveBeenCalledTimes(2);
    expect(notice).not.toHaveBeenCalled();
  });

  it('refreshes an open search only for the current session after a successful sync', async () => {
    const { qc, stop } = setup();
    const current = ['search', 's1', 'meeting'];
    const other = ['search', 's2', 'other term'];
    const refresh = vi.fn(async () => ['updated']);
    qc.setQueryData(current, ['before']);
    qc.setQueryData(other, ['unrelated']);
    const unsubscribe = new QueryObserver(qc, { queryKey: current, queryFn: refresh }).subscribe(() => {});
    try {
      await advance(120_000);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(qc.getQueryData(current)).toEqual(['updated']);
      expect(qc.getQueryState(other)?.isInvalidated).toBe(false);
    } finally {
      unsubscribe();
      stop();
    }
  });

  it('skips hidden and offline ticks and shares a 30-second cooldown on visibility and reconnect', async () => {
    const { trigger } = setup();
    Object.assign(document, { visibilityState: 'hidden' });
    visibility();
    online();
    await advance(120_000);
    Object.assign(navigator, { onLine: false });
    Object.assign(document, { visibilityState: 'visible' });
    visibility();
    await advance(120_000);
    expect(trigger).not.toHaveBeenCalled();
    Object.assign(navigator, { onLine: true });
    online();
    await advance(29_999);
    visibility();
    await advance(1);
    expect(trigger).toHaveBeenCalledTimes(1);
    visibility();
    await advance();
    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it('respects a recent login sync but lets the user sync explicitly', async () => {
    const { trigger, manual, notice } = setup(0);
    online();
    await advance(20_000);
    expect(trigger).not.toHaveBeenCalled();
    manual();
    await advance(10_000);
    online();
    await advance();
    expect(trigger).toHaveBeenCalledExactlyOnceWith({ forceFull: false });
    expect(notice).toHaveBeenCalledWith('info', 'Synced 2 calendars (3 updated).');
  });

  it.each(['manual', 'automatic'])('prevents both kinds of overlap during a long %s sync', async (first) => {
    const { trigger, manual } = setup();
    trigger.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(result), 150_000)));
    if (first === 'manual') manual();
    else online();
    manual();
    visibility();
    await advance(120_000);
    manual();
    await advance(30_000);
    online();
    await advance(30_000);
    expect(trigger).toHaveBeenCalledTimes(1);
    online();
    await advance();
    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it('checks the live session and server sync status on every trigger', async () => {
    const { qc, trigger, manual } = setup();
    qc.setQueryData(queryKeys.session, { ...session, account: { lastSyncStatus: 'syncing' } });
    online();
    expect(qc.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
    qc.setQueryData(queryKeys.session, { ...session, session: { id: 's1', expiresAt: 0 } });
    visibility();
    qc.setQueryData(queryKeys.session, null);
    manual();
    await advance(120_000);
    expect(trigger).not.toHaveBeenCalled();
    qc.setQueryData(queryKeys.session, session);
    online();
    await advance();
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('reports CalDAV failures once until recovery and refreshes an expired app session', async () => {
    const { trigger, notice, qc } = setup();
    const failure = new ApiClientError(401, 'CALDAV_AUTH_FAILED', 'Invalid CalDAV credentials');
    trigger.mockRejectedValue(failure);
    await advance(240_000);
    expect(notice).toHaveBeenCalledExactlyOnceWith('error',
      'Sync failed: The CalDAV server refused access. Check your password and calendar permissions.');
    trigger.mockResolvedValueOnce(result);
    await advance(240_000);
    expect(notice).toHaveBeenCalledTimes(2);
    qc.setQueryData(queryKeys.session, session);
    trigger.mockRejectedValueOnce(new ApiClientError(401, 'UNAUTHORIZED', 'Session expired'));
    await advance(120_000);
    expect(qc.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
    expect(notice).toHaveBeenCalledTimes(2);
  });

  it('notifies only on new conflict identities, including replacements at the same count', async () => {
    const { qc, trigger, notice, manual } = setup();
    trigger.mockResolvedValue({ ...result, conflictsCount: 1 });
    let next = { conflicts: [{ objectId: 'old', detectedAt: 1 }] };
    qc.setQueryData(queryKeys.conflicts, next);
    const unsubscribe = new QueryObserver(qc, {
      queryKey: queryKeys.conflicts, queryFn: async () => next,
    }).subscribe(() => {});
    await advance(120_000);
    expect(notice).not.toHaveBeenCalled();
    next = { conflicts: [{ objectId: 'new', detectedAt: 2 }] };
    await advance(240_000);
    expect(notice).toHaveBeenCalledExactlyOnceWith('error', expect.stringContaining('1 conflict'));
    manual();
    await advance();
    expect(notice).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('does not repeat increased conflict totals if the list is unavailable', async () => {
    const { trigger, notice } = setup();
    trigger.mockResolvedValue({ ...result, conflictsCount: 2 });
    await advance(240_000);
    expect(notice).toHaveBeenCalledExactlyOnceWith('error', expect.stringContaining('2 conflict'));
  });

  it('skips pending writes and does not overwrite optimistic data if a write starts mid-sync', async () => {
    const { qc, trigger } = setup();
    const key = queryKeys.todos('all');
    const refetch = vi.fn(async () => 'server');
    qc.setQueryData(key, 'before');
    const unsubscribe = new QueryObserver(qc, { queryKey: key, queryFn: refetch }).subscribe(() => {});
    trigger.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(result), 5_000)));
    online();
    await advance(1_000);
    const write = new MutationObserver(qc, {
      onMutate: () => qc.setQueryData(key, 'optimistic'),
      mutationFn: () => new Promise<void>((resolve) => setTimeout(resolve, 125_000)),
    }).mutate();
    await advance(119_000);
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
    expect(qc.getQueryData(key)).toBe('optimistic');
    await advance(6_000);
    await write;
    online();
    await advance();
    expect(qc.getQueryData(key)).toBe('server');
    unsubscribe();
  });

  it('removes the timer and both listeners, ignoring stale manual clicks and late results', async () => {
    const removeVisibility = vi.spyOn(document, 'removeEventListener');
    const removeOnline = vi.spyOn(window, 'removeEventListener');
    const { qc, trigger, notice, manual, stop } = setup();
    trigger.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(result), 1_000)));
    manual();
    await advance();
    stop();
    qc.setQueryData(queryKeys.session, { ...session, session: { id: 's2', expiresAt: 3_600_000 } });
    await advance(1_000);
    expect(qc.getQueryState(queryKeys.session)?.isInvalidated).toBe(false);
    expect(removeVisibility).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(removeOnline).toHaveBeenCalledWith('online', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    manual();
    await advance(120_000);
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(notice).not.toHaveBeenCalled();
  });
});
