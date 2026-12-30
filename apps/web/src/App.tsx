import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CalendarView,
  CreateEventRequest,
  CreateTodoRequest,
  EventOccurrenceDto,
  RecurrenceEditScope,
  UpdateEventRequest,
  UpdateTodoRequest,
} from '@calvora/shared';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { ApiClientError } from './api/client';
import {
  useCalendarsQuery,
  useConflictsQuery,
  useCreateEventMutation,
  useCreateTodoMutation,
  useDeleteEventMutation,
  useDeleteTodoMutation,
  useEventsQuery,
  useLogoutMutation,
  useResolveConflictMutation,
  useSessionQuery,
  useSyncMutation,
  useTimeBlockTodoMutation,
  useTodosQuery,
  useUpdateCalendarMutation,
  useUpdateEventMutation,
  useUpdatePreferencesMutation,
  useUpdateTodoMutation,
} from './api/queries';
import { ConnectScreen } from './components/auth/ConnectScreen';
import { MonthGridView } from './components/calendar/MonthGridView';
import { TimeGridView } from './components/calendar/TimeGridView';
import { ConflictModal } from './components/conflicts/ConflictModal';
import { EventModal, type EventModalDraft } from './components/event-modal/EventModal';
import { CalendarSidebar } from './components/layout/CalendarSidebar';
import { SidePanel, useDockedPanels } from './components/layout/SidePanel';
import { TopBar } from './components/layout/TopBar';
import { TodoSidebar } from './components/todos/TodoSidebar';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import type { ComputedTimeRange, DraggedTodoPayload } from './lib/dnd';
import {
  addDaysToDateKey,
  addMonthsToDateKey,
  detectBrowserTimezone,
  getTodayDateKey,
  getViewRange,
  getZonedParts,
  parseDateKey,
  zonedDateTimeToUtcMs,
} from './lib/datetime';

type EventModalState =
  | { open: false }
  | { open: true; mode: 'create'; draft: EventModalDraft }
  | { open: true; mode: 'edit'; event: EventOccurrenceDto };

interface BannerNotice {
  kind: 'info' | 'error';
  message: string;
}

function formatError(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Unexpected error occurred.';
}

function computeDefaultSlot(dateKey: string, timezone: string, durationMinutes = 60) {
  const todayKey = getTodayDateKey(timezone);
  const parsed = parseDateKey(dateKey);
  let startHour = 9;
  let startMinute = 0;

  if (dateKey === todayKey) {
    const now = getZonedParts(Date.now(), timezone);
    const roundedMinutes = Math.ceil((now.hour * 60 + now.minute + 1) / 30) * 30;
    const clamped = Math.min(22 * 60, Math.max(0, roundedMinutes));
    startHour = Math.floor(clamped / 60);
    startMinute = clamped % 60;
  }

  const startMs = zonedDateTimeToUtcMs(
    parsed.year,
    parsed.month,
    parsed.day,
    startHour,
    startMinute,
    timezone,
  );
  const endMs = startMs + durationMinutes * 60_000;
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export function App() {
  const sessionQuery = useSessionQuery();
  const sessionData = sessionQuery.data;
  const isAuthenticated = Boolean(sessionData);

  const timezone = sessionData?.session.userTimezone || detectBrowserTimezone();
  const [view, setView] = useState<CalendarView>('week');
  const [viewInitialized, setViewInitialized] = useState(false);
  const [anchorDateKey, setAnchorDateKey] = useState(() => getTodayDateKey(timezone));
  const docked = useDockedPanels();
  const [showTasks, setShowTasks] = useState(true);
  const [drawer, setDrawer] = useState<'calendars' | 'tasks' | null>(null);
  const todoPanelOpen = docked ? showTasks : drawer === 'tasks';
  useEffect(() => setDrawer(null), [docked, isAuthenticated]);

  const [modalState, setModalState] = useState<EventModalState>({ open: false });
  const [modalError, setModalError] = useState<string | null>(null);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  useEffect(() => {
    if (conflictsOpen) setDrawer(null);
  }, [conflictsOpen]);
  const [resolvingObjectId, setResolvingObjectId] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  useEffect(() => {
    if (sessionData && !viewInitialized) {
      setView(sessionData.session.defaultView);
      setAnchorDateKey(getTodayDateKey(sessionData.session.userTimezone));
      setViewInitialized(true);
    } else if (!sessionData && viewInitialized) {
      setViewInitialized(false);
    }
  }, [sessionData, viewInitialized]);

  const todayDateKey = getTodayDateKey(timezone);
  const viewRange = useMemo(
    () => getViewRange(view, anchorDateKey, timezone),
    [view, anchorDateKey, timezone],
  );

  const calendarsQuery = useCalendarsQuery(isAuthenticated);
  const calendars = calendarsQuery.data?.calendars ?? [];

  const calendarsById = useMemo(
    () => new Map(calendars.map((c) => [c.id, c])),
    [calendars],
  );

  const visibleEventCalendarIds = useMemo(
    () => calendars.filter((c) => c.visible && c.supportsVevent).map((c) => c.id),
    [calendars],
  );

  const eventsQuery = useEventsQuery(
    viewRange.startIso,
    viewRange.endIso,
    timezone,
    visibleEventCalendarIds,
    isAuthenticated,
  );
  const todosQuery = useTodosQuery(isAuthenticated);
  const conflictsQuery = useConflictsQuery(isAuthenticated);

  const logoutMutation = useLogoutMutation();
  const updatePrefsMutation = useUpdatePreferencesMutation();
  const updateCalendarMutation = useUpdateCalendarMutation();
  const createEventMutation = useCreateEventMutation();
  const updateEventMutation = useUpdateEventMutation();
  const deleteEventMutation = useDeleteEventMutation();
  const createTodoMutation = useCreateTodoMutation();
  const updateTodoMutation = useUpdateTodoMutation();
  const deleteTodoMutation = useDeleteTodoMutation();
  const timeBlockMutation = useTimeBlockTodoMutation();
  const resolveConflictMutation = useResolveConflictMutation();
  const syncMutation = useSyncMutation();

  const occurrences = eventsQuery.data?.occurrences ?? [];
  const todos = todosQuery.data?.todos ?? [];
  const conflicts = conflictsQuery.data?.conflicts ?? [];

  const showNotice = useCallback((kind: 'info' | 'error', message: string) => {
    setNotice({ kind, message });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const handleChangeView = useCallback(
    (nextView: CalendarView) => {
      setView(nextView);
      updatePrefsMutation.mutate({ defaultView: nextView });
    },
    [updatePrefsMutation],
  );

  const handleChangeTimezone = useCallback(
    (nextTz: string) => {
      updatePrefsMutation.mutate(
        { userTimezone: nextTz },
        {
          onError: (err) => showNotice('error', formatError(err)),
        },
      );
    },
    [updatePrefsMutation, showNotice],
  );

  const handleNavigate = useCallback(
    (direction: 'prev' | 'next' | 'today') => {
      if (direction === 'today') {
        setAnchorDateKey(getTodayDateKey(timezone));
        return;
      }
      const delta = direction === 'next' ? 1 : -1;
      setAnchorDateKey((current) => {
        if (view === 'day') return addDaysToDateKey(current, delta);
        if (view === 'week') return addDaysToDateKey(current, delta * 7);
        return addMonthsToDateKey(current, delta);
      });
    },
    [view, timezone],
  );

  const openNewEventModal = useCallback(
    (draft?: Partial<EventModalDraft>) => {
      const slot = computeDefaultSlot(anchorDateKey, timezone, 60);
      setModalError(null);
      setModalState({
        open: true,
        mode: 'create',
        draft: {
          startIso: draft?.startIso ?? slot.startIso,
          endIso: draft?.endIso ?? slot.endIso,
          isAllDay: draft?.isAllDay ?? false,
          summary: draft?.summary,
          description: draft?.description,
          linkedTodoUid: draft?.linkedTodoUid,
        },
      });
    },
    [anchorDateKey, timezone],
  );

  const handleSelectEvent = useCallback((occ: EventOccurrenceDto) => {
    setModalError(null);
    setModalState({ open: true, mode: 'edit', event: occ });
  }, []);

  const handleCreateAtSlot = useCallback(
    (startIso: string, endIso: string, isAllDay: boolean) => {
      openNewEventModal({ startIso, endIso, isAllDay });
    },
    [openNewEventModal],
  );

  const handleSync = useCallback(() => {
    syncMutation.mutate(
      { forceFull: false },
      {
        onSuccess: (res) => {
          if (res.conflictsCount > 0) {
            showNotice(
              'error',
              `Sync finished with ${res.conflictsCount} conflict(s). Click Conflicts to resolve.`,
            );
          } else {
            showNotice(
              'info',
              `Synced ${res.syncedCalendars} calendar(s) (${res.updatedObjects} updated).`,
            );
          }
        },
        onError: (err) => showNotice('error', `Sync failed: ${formatError(err)}`),
      },
    );
  }, [syncMutation, showNotice]);

  const handleCreateEvent = useCallback(
    (input: CreateEventRequest) => {
      setModalError(null);
      createEventMutation.mutate(input, {
        onSuccess: () => setModalState({ open: false }),
        onError: (err) => setModalError(formatError(err)),
      });
    },
    [createEventMutation],
  );

  const handleUpdateEvent = useCallback(
    (uid: string, input: UpdateEventRequest) => {
      setModalError(null);
      updateEventMutation.mutate(
        { uid, payload: input },
        {
          onSuccess: () => setModalState({ open: false }),
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409) {
              setModalState({ open: false });
              setConflictsOpen(true);
              showNotice(
                'error',
                'ETag conflict detected (412). Choose local or remote version.',
              );
              return;
            }
            setModalError(formatError(err));
          },
        },
      );
    },
    [updateEventMutation, showNotice],
  );

  const handleDeleteEvent = useCallback(
    (params: {
      uid: string;
      calendarId: string;
      etag: string | null;
      scope: RecurrenceEditScope;
      recurrenceId: string | null;
    }) => {
      setModalError(null);
      deleteEventMutation.mutate(
        {
          uid: params.uid,
          query: {
            calendarId: params.calendarId,
            etag: params.etag ?? undefined,
            scope: params.scope,
            recurrenceId: params.recurrenceId ?? undefined,
          },
        },
        {
          onSuccess: () => setModalState({ open: false }),
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409) {
              setModalState({ open: false });
              setConflictsOpen(true);
              showNotice(
                'error',
                'ETag conflict detected while deleting. Please resolve in Sync Conflicts.',
              );
              return;
            }
            setModalError(formatError(err));
          },
        },
      );
    },
    [deleteEventMutation, showNotice],
  );

  const handleCreateTodo = useCallback(
    (payload: CreateTodoRequest) => {
      createTodoMutation.mutate(payload, {
        onError: (err) => showNotice('error', `Could not create task: ${formatError(err)}`),
      });
    },
    [createTodoMutation, showNotice],
  );

  const handleUpdateTodo = useCallback(
    (uid: string, payload: UpdateTodoRequest) => {
      updateTodoMutation.mutate(
        { uid, payload },
        {
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409) {
              setConflictsOpen(true);
              showNotice('error', 'Task modified on server. Resolve conflict to continue.');
              return;
            }
            showNotice('error', `Could not update task: ${formatError(err)}`);
          },
        },
      );
    },
    [updateTodoMutation, showNotice],
  );

  const handleDeleteTodo = useCallback(
    (params: { uid: string; calendarId: string; etag: string | null }) => {
      deleteTodoMutation.mutate(
        {
          uid: params.uid,
          query: {
            calendarId: params.calendarId,
            etag: params.etag ?? undefined,
          },
        },
        {
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409) {
              setConflictsOpen(true);
              showNotice('error', 'Task modified on server. Resolve conflict to continue.');
              return;
            }
            showNotice('error', `Could not delete task: ${formatError(err)}`);
          },
        },
      );
    },
    [deleteTodoMutation, showNotice],
  );

  const handleChangeEventTime = (event: EventOccurrenceDto, range: ComputedTimeRange) => {
    if (event.isRecurring && !event.recurrenceId) return;
    updateEventMutation.mutate({
      uid: event.uid,
      payload: {
        calendarId: event.calendarId,
        etag: event.etag,
        scope: event.isRecurring ? 'this' : 'all',
        recurrenceId: event.recurrenceId,
        start: range.startIso,
        end: range.endIso,
      },
    }, {
      onError: (err) => {
        if (err instanceof ApiClientError && err.status === 409) setConflictsOpen(true);
        showNotice('error', `Could not reschedule event: ${formatError(err)}`);
      },
    });
  };

  const handleTimeBlock = useCallback(
    (source: DraggedTodoPayload, range?: ComputedTimeRange) => {
      const todo = todos.find((item) => item.uid === source.uid && item.calendarId === source.calendarId);
      if (!todo || todo.syncStatus !== 'synced' || todo.status === 'COMPLETED' || todo.status === 'CANCELLED') {
        showNotice('error', 'This task is no longer available for scheduling.');
        return;
      }
      const preferredCal = calendarsById.get(todo.calendarId);
      const targetCal =
        preferredCal?.visible && preferredCal.supportsVevent && !preferredCal.readOnly
          ? preferredCal
          : calendars.find((c) => c.visible && c.supportsVevent && !c.readOnly);

      if (!targetCal) {
        showNotice('error', 'Show a writable event calendar to schedule a task.');
        return;
      }

      const slot = range ?? computeDefaultSlot(anchorDateKey, timezone, todo.estimatedMinutes || 30);
      timeBlockMutation.mutate(
        {
          uid: todo.uid,
          summary: todo.summary,
          payload: {
            sourceCalendarId: todo.calendarId,
            targetCalendarId: targetCal.id,
            start: slot.startIso,
            end: slot.endIso,
            timezone,
          },
        },
        {
          onSuccess: () =>
            showNotice('info', `Time-blocked "${todo.summary}" on ${targetCal.displayName}.`),
          onError: (err) => showNotice('error', `Time-block failed: ${formatError(err)}`),
        },
      );
    },
    [todos, calendars, calendarsById, anchorDateKey, timezone, timeBlockMutation, showNotice],
  );

  const handleResolveConflict = useCallback(
    (objectId: string, resolution: 'keep_local' | 'keep_remote') => {
      setConflictError(null);
      setResolvingObjectId(objectId);
      resolveConflictMutation.mutate(
        { objectId, payload: { resolution } },
        {
          onSuccess: () => {
            setResolvingObjectId(null);
            showNotice(
              'info',
              resolution === 'keep_local'
                ? 'Conflict resolved: kept local version.'
                : 'Conflict resolved: restored server version.',
            );
          },
          onError: (err) => {
            setResolvingObjectId(null);
            setConflictError(formatError(err));
          },
        },
      );
    },
    [resolveConflictMutation, showNotice],
  );

  useKeyboardShortcuts({
    enabled: isAuthenticated && !modalState.open && !conflictsOpen && !drawer,
    onNewEvent: () => openNewEventModal(),
    onToday: () => handleNavigate('today'),
    onSwitchView: handleChangeView,
    onPrevious: () => handleNavigate('prev'),
    onNext: () => handleNavigate('next'),
  });

  if (sessionQuery.isLoading) {
    return (
      <div className='min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 gap-2 text-sm'>
        <Loader2 className='w-5 h-5 animate-spin text-brand-600' />
        Checking session...
      </div>
    );
  }

  if (!sessionData) {
    return <ConnectScreen />;
  }

  return (
    <div className='h-dvh flex flex-col overflow-hidden bg-slate-50'>
      <TopBar
        account={sessionData.account}
        view={view}
        anchorDateKey={anchorDateKey}
        timezone={timezone}
        isSyncing={syncMutation.isPending || sessionData.account.lastSyncStatus === 'syncing'}
        conflictsCount={conflicts.length}
        todoPanelOpen={todoPanelOpen}
        onNavigate={handleNavigate}
        onChangeView={handleChangeView}
        onChangeTimezone={handleChangeTimezone}
        onSync={handleSync}
        onNewEvent={() => openNewEventModal()}
        onOpenConflicts={() => {
          setConflictError(null);
          setConflictsOpen(true);
        }}
        onOpenCalendars={() => setDrawer('calendars')}
        onToggleTodoPanel={() => docked ? setShowTasks((open) => !open) : setDrawer('tasks')}
        onLogout={() => logoutMutation.mutate()}
      />

      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : undefined}
          aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
          className={
            'px-4 py-2 text-xs flex items-center justify-between border-b shrink-0 ' +
            (notice.kind === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-brand-50 border-brand-200 text-brand-800')
          }
        >
          <div className='flex items-center gap-2'>
            {notice.kind === 'error' && <AlertTriangle className='w-3.5 h-3.5 shrink-0' />}
            <span>{notice.message}</span>
          </div>
          <button
            type='button'
            onClick={() => setNotice(null)}
            aria-label='Dismiss notification'
            className='p-0.5 rounded hover:bg-black/5'
          >
            <X className='w-3.5 h-3.5' />
          </button>
        </div>
      )}

      <div className='flex-1 flex min-h-0 overflow-hidden'>
        <SidePanel title='Calendars' docked={docked} open={docked || drawer === 'calendars'} onClose={() => setDrawer(null)}>
          <CalendarSidebar
            calendars={calendars}
            anchorDateKey={anchorDateKey}
            todayDateKey={todayDateKey}
            onSelectDate={(dateKey) => {
              setAnchorDateKey(dateKey);
              setDrawer(null);
            }}
            onToggleCalendar={(calendarId, visible) =>
              updateCalendarMutation.mutate({ id: calendarId, payload: { visible } })
            }
            onChangeColor={(calendarId, color) =>
              updateCalendarMutation.mutate({ id: calendarId, payload: { color } })
            }
          />
        </SidePanel>

        <main className='flex-1 flex flex-col min-w-0 min-h-0 bg-white'>
          {view === 'month' ? (
            <MonthGridView
              days={viewRange.visibleDays}
              anchorDateKey={anchorDateKey}
              todayDateKey={todayDateKey}
              timezone={timezone}
              occurrences={occurrences}
              calendarsById={calendarsById}
              onSelectEvent={handleSelectEvent}
              onSelectDay={(dateKey) => {
                setAnchorDateKey(dateKey);
                handleChangeView('day');
              }}
              onCreateAtSlot={handleCreateAtSlot}
            />
          ) : (
            <TimeGridView
              onChangeEventTime={handleChangeEventTime}
              onDropTodo={handleTimeBlock}
              days={viewRange.visibleDays}
              todayDateKey={todayDateKey}
              timezone={timezone}
              occurrences={occurrences}
              calendarsById={calendarsById}
              onSelectEvent={handleSelectEvent}
              onCreateAtSlot={handleCreateAtSlot}
            />
          )}
        </main>

        <SidePanel title='Tasks' docked={docked} open={todoPanelOpen} onClose={() => setDrawer(null)}>
          <TodoSidebar
            hasTimeGrid={docked && view !== 'month'}
            todos={todos}
            calendars={calendars}
            timezone={timezone}
            isLoading={todosQuery.isLoading}
            isCreating={createTodoMutation.isPending}
            onCreateTodo={handleCreateTodo}
            onUpdateTodo={handleUpdateTodo}
            onDeleteTodo={handleDeleteTodo}
            onQuickTimeBlock={(todo) => {
              handleTimeBlock(todo);
              setDrawer(null);
            }}
          />
        </SidePanel>
      </div>

      <EventModal
        isOpen={modalState.open}
        mode={modalState.open ? modalState.mode : 'create'}
        calendars={calendars}
        timezone={timezone}
        initialEvent={modalState.open && modalState.mode === 'edit' ? modalState.event : null}
        initialDraft={modalState.open && modalState.mode === 'create' ? modalState.draft : null}
        isSaving={createEventMutation.isPending || updateEventMutation.isPending}
        isDeleting={deleteEventMutation.isPending}
        errorMessage={modalError}
        onClose={() => setModalState({ open: false })}
        onCreate={handleCreateEvent}
        onUpdate={handleUpdateEvent}
        onDelete={handleDeleteEvent}
      />

      <ConflictModal
        isOpen={conflictsOpen}
        conflicts={conflicts}
        resolvingObjectId={resolvingObjectId}
        errorMessage={conflictError}
        onClose={() => setConflictsOpen(false)}
        onResolve={handleResolveConflict}
      />
    </div>
  );
}
