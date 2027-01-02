import { t, useLanguage } from './lib/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CreateEventRequest,
  CreateTodoRequest,
  EventOccurrenceDto,
  MoveEventRequest,
  RecurrenceEditScope,
  SearchResult,
  UpdateEventRequest,
  UpdateTodoRequest,
} from '@calvora/shared';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { ApiClientError, type AuthSessionPayload } from './api/client';
import {
  useCalendarsQuery,
  useConflictsQuery,
  useCreateEventMutation,
  useCreateTodoMutation,
  useDeleteEventMutation,
  useDeleteTodoMutation,
  useEventsQuery,
  useLogoutMutation,
  useMoveEventMutation,
  useResolveConflictMutation,
  useSessionQuery,
  useTimeBlockTodoMutation,
  useTodosQuery,
  useUndoDeleteMutation,
  useUpdateCalendarMutation,
  useUpdateEventMutation,
  useUpdatePreferencesMutation,
  useUpdateTodoMutation,
} from './api/queries';
import { ConnectScreen } from './components/auth/ConnectScreen';
import { AgendaView } from './components/calendar/AgendaView';
import { MonthGridView } from './components/calendar/MonthGridView';
import { TimeGridView } from './components/calendar/TimeGridView';
import { ConflictModal, type ConflictResolution } from './components/conflicts/ConflictModal';
import { EventModal, type EventModalDraft } from './components/event-modal/EventModal';
import { moveErrorText } from './components/event-modal/MoveEventFields';
import { BottomNav } from './components/layout/BottomNav';
import { CalendarSidebar } from './components/layout/CalendarSidebar';
import { CalendarNameDialog, type CalendarNameTarget } from './components/layout/CalendarNameDialog';
import { IcsImportDialog } from './components/layout/IcsImportDialog';
import { SidePanel, useDockedPanels } from './components/layout/SidePanel';
import { TopBar } from './components/layout/TopBar';
import { UndoNotice, type UndoOffer } from './components/layout/UndoNotice';
import { ReminderCenter } from './components/reminders/ReminderCenter';
import { SearchModal } from './components/search/SearchModal';
import { TodoSidebar, useTaskDraft } from './components/todos/TodoSidebar';
import { useAutoSync } from './hooks/useAutoSync';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useReminderNotifications } from './hooks/useReminderNotifications';
import { useSwipeNavigation } from './hooks/useSwipeNavigation';
import type { DraggedTodoPayload, EventTimes } from './lib/dnd';
import { pasteDraft } from './lib/event-copy';
import { errorText as formatError } from './lib/errors';
import { toggleDonePatch } from './lib/tasks';
import { calendarSections, orderCalendars, useCalendarPreferences, useDisplayPreferences, withDefaultFirst } from './lib/preferences';
import {
  type AppView,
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
  const language = useLanguage();
  const sessionQuery = useSessionQuery();
  const sessionData = sessionQuery.data;

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  if (sessionQuery.isLoading) {
    return (
      <div className='min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 gap-2 text-sm'>
        <Loader2 className='w-5 h-5 animate-spin text-brand-600' />
        {t('Checking session...')}
      </div>
    );
  }

  if (!sessionData) {
    return <ConnectScreen />;
  }

  // A new session must never inherit editors, selections or notices from a previous one.
  return <CalendarWorkspace key={sessionData.session.id} sessionData={sessionData} />;
}

function CalendarWorkspace({ sessionData }: { sessionData: AuthSessionPayload }) {
  const timezone = sessionData.session.userTimezone || detectBrowserTimezone();
  const [view, setView] = useState<AppView>(sessionData.session.defaultView);
  const [anchorDateKey, setAnchorDateKey] = useState(() => getTodayDateKey(timezone));
  const { weekStart } = useDisplayPreferences();
  const docked = useDockedPanels();
  const [showTasks, setShowTasks] = useState(true);
  const [drawer, setDrawer] = useState<'calendars' | 'tasks' | null>(null);
  const todoPanelOpen = docked ? showTasks : drawer === 'tasks';
  useEffect(() => setDrawer(null), [docked]);

  const [modalState, setModalState] = useState<EventModalState>({ open: false });
  const [modalError, setModalError] = useState<string | null>(null);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [calendarNameTarget, setCalendarNameTarget] = useState<CalendarNameTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [searchTarget, setSearchTarget] = useState<SearchResult | null>(null);
  const clearSearchTarget = useCallback(() => setSearchTarget(null), []);
  useEffect(() => {
    if (conflictsOpen) {
      setDrawer(null);
      setSearchOpen(false);
    }
  }, [conflictsOpen]);
  const [resolvingObjectId, setResolvingObjectId] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [undoOffer, setUndoOffer] = useState<UndoOffer | null>(null);
  const closeUndo = useCallback(() => setUndoOffer(null), []);
  // Meetings and uncertain versions come without a token and cannot be undone.
  const offerUndo = useCallback((token: string | undefined, name: string) =>
    setUndoOffer(token ? { token, name: name || t('Untitled') } : null), []);

  const todayDateKey = getTodayDateKey(timezone);
  const viewRange = useMemo(
    () => getViewRange(view, anchorDateKey, timezone, weekStart),
    [view, anchorDateKey, timezone, weekStart],
  );

  const calendarsQuery = useCalendarsQuery();
  const { order, groups, eventCalendarId, taskCalendarId } = useCalendarPreferences(sessionData.account.id);
  const calendars = useMemo(
    () => calendarSections(orderCalendars(calendarsQuery.data?.calendars ?? [], order), groups).flatMap((section) => section.calendars),
    [calendarsQuery.data, order, groups],
  );
  // New items go to the first suitable calendar of the list they receive.
  const eventCalendars = useMemo(() => withDefaultFirst(calendars, eventCalendarId), [calendars, eventCalendarId]);
  const taskCalendars = useMemo(() => withDefaultFirst(calendars, taskCalendarId), [calendars, taskCalendarId]);
  const importTargets = calendars.filter(cal => !cal.readOnly && (cal.supportsVevent || cal.supportsVtodo));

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
  );
  const todosQuery = useTodosQuery();
  const conflictsQuery = useConflictsQuery();

  const logoutMutation = useLogoutMutation();
  const updatePrefsMutation = useUpdatePreferencesMutation();
  const updateCalendarMutation = useUpdateCalendarMutation();
  const createEventMutation = useCreateEventMutation();
  const updateEventMutation = useUpdateEventMutation();
  const deleteEventMutation = useDeleteEventMutation();
  const moveEventMutation = useMoveEventMutation();
  const createTodoMutation = useCreateTodoMutation();
  const updateTodoMutation = useUpdateTodoMutation();
  const deleteTodoMutation = useDeleteTodoMutation();
  const timeBlockMutation = useTimeBlockTodoMutation();
  const resolveConflictMutation = useResolveConflictMutation();
  const undoMutation = useUndoDeleteMutation();
  const writing = [createEventMutation, updateEventMutation, deleteEventMutation, moveEventMutation, createTodoMutation,
    updateTodoMutation, deleteTodoMutation, timeBlockMutation, resolveConflictMutation, undoMutation].some(m => m.isPending);
  const taskDraft = useTaskDraft(timezone);
  const unsavedTask = !!taskDraft.newSummary.trim() || taskDraft.dirtyEdit;
  useEffect(() => {
    if (!writing && !unsavedTask) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [writing, unsavedTask]);

  const occurrences = eventsQuery.data?.occurrences ?? [];
  const todos = todosQuery.data?.todos ?? [];
  const conflicts = conflictsQuery.data?.conflicts ?? [];

  const showNotice = useCallback((kind: 'info' | 'error', message: string) => {
    setNotice({ kind, message });
  }, []);
  const { handleSync, isSyncing } = useAutoSync(sessionData.session.id, showNotice);
  const notifications = useReminderNotifications(
    sessionData.account.id,
    timezone,
    calendars,
    (message) => showNotice('error', message),
  );

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const handleChangeView = useCallback(
    (nextView: AppView) => {
      setView(nextView);
      if (nextView !== 'agenda') updatePrefsMutation.mutate({ defaultView: nextView });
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
        if (view === 'week' || view === 'agenda') return addDaysToDateKey(current, delta * 7);
        return addMonthsToDateKey(current, delta);
      });
    },
    [view, timezone],
  );

  const swipeHandlers = useSwipeNavigation(handleNavigate);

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

  const handleDuplicateEvent = useCallback((draft: EventModalDraft) => {
    setModalError(null);
    setModalState({ open: true, mode: 'create', draft });
  }, []);

  // Kept only in memory: the workspace, and the copy with it, ends with the session.
  const [copiedEvent, setCopiedEvent] = useState<EventOccurrenceDto | null>(null);
  const handleCopyEvent = (event: EventOccurrenceDto) => {
    setCopiedEvent(event);
    showNotice('info', t('Copied "{event}". Press Ctrl/⌘ V to paste it on a day.', { event: event.summary }));
  };
  const copyFocusedEvent = () => {
    const id = document.activeElement?.closest<HTMLElement>('[data-event-id]')?.dataset.eventId;
    const event = occurrences.find((occ) => occ.id === id);
    if (event) handleCopyEvent(event);
    return Boolean(event);
  };
  const pasteEvent = () => {
    if (!copiedEvent) return false;
    const day = document.activeElement?.closest<HTMLElement>('[data-day], [data-month-date], [data-grid-date]')?.dataset;
    handleDuplicateEvent(pasteDraft(copiedEvent, day?.day ?? day?.monthDate ?? day?.gridDate ?? anchorDateKey, timezone, calendars));
    return true;
  };

  const handleSelectEvent = useCallback((occ: EventOccurrenceDto) => {
    setModalError(null);
    setModalState({ open: true, mode: 'edit', event: occ });
  }, []);

  const handleSearchResult = (result: SearchResult) => {
    setSearchOpen(false);
    if (result.componentType === 'VTODO') {
      if (docked) setShowTasks(true);
      else setDrawer('tasks');
      setSearchTarget(result);
      return;
    }
    if (result.atUtcMs === null) return;
    setAnchorDateKey(getTodayDateKey(result.isAllDay ? 'UTC' : timezone, result.atUtcMs));
    setSearchTarget(result);
  };

  // Wait for the selected date's query: the previous range can still be visible as placeholder data.
  useEffect(() => {
    if (searchTarget?.componentType !== 'VEVENT' || eventsQuery.isFetching || eventsQuery.isPlaceholderData) return;
    const event = eventsQuery.data?.occurrences.find(occ =>
      occ.objectId === searchTarget.objectId && occ.startUtcMs === searchTarget.atUtcMs);
    if (event) handleSelectEvent(event);
    else showNotice('info', t('This occurrence is no longer available on the selected date.'));
    setSearchTarget(null);
  }, [searchTarget, eventsQuery.data, eventsQuery.isFetching, eventsQuery.isPlaceholderData, handleSelectEvent, showNotice]);

  const handleCreateAtSlot = useCallback(
    (startIso: string, endIso: string, isAllDay: boolean) => {
      openNewEventModal({ startIso, endIso, isAllDay });
    },
    [openNewEventModal],
  );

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
            if (err instanceof ApiClientError && err.status === 409 && !err.code.startsWith('SPLIT_')) {
              setModalState({ open: false });
              setConflictsOpen(true);
              showNotice(
                'error',
                t('ETag conflict detected (412). Choose local or remote version.'),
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

  const handleMoveEvent = (uid: string, payload: MoveEventRequest) => {
    const event = modalState.open && modalState.mode === 'edit' ? modalState.event.summary : '';
    const calendar = calendarsById.get(payload.targetCalendarId)?.displayName ?? '';
    setModalError(null);
    moveEventMutation.mutate({ uid, payload }, {
      onSuccess: () => {
        setModalState({ open: false });
        showNotice('info', t('Moved "{event}" to {calendar}.', { event, calendar }));
      },
      onError: (err) => setModalError(moveErrorText(err) ?? formatError(err)),
    });
  };

  const handleDeleteEvent = useCallback(
    (params: {
      uid: string;
      calendarId: string;
      etag: string | null;
      scope: RecurrenceEditScope;
      recurrenceId: string | null;
    }) => {
      setModalError(null);
      const name = modalState.open && modalState.mode === 'edit' ? modalState.event.summary : '';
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
          onSuccess: (deleted) => {
            setModalState({ open: false });
            offerUndo(deleted.undoToken, name);
          },
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409 && !err.code.startsWith('SPLIT_')) {
              setModalState({ open: false });
              setConflictsOpen(true);
              showNotice(
                'error',
                t('ETag conflict detected while deleting. Please resolve in Sync Conflicts.'),
              );
              return;
            }
            setModalError(formatError(err));
          },
        },
      );
    },
    [deleteEventMutation, modalState, offerUndo, showNotice],
  );

  const handleCreateTodo = useCallback(
    (payload: CreateTodoRequest, onSuccess: () => void) => {
      createTodoMutation.mutate(payload, {
        onSuccess,
        onError: (err) => showNotice('error', t('Could not create task: {error}', { error: formatError(err) })),
      });
    },
    [createTodoMutation, showNotice],
  );

  const handleUpdateTodo = useCallback(
    (uid: string, payload: UpdateTodoRequest, onSuccess?: () => void) => {
      updateTodoMutation.mutate(
        { uid, payload },
        {
          onSuccess,
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409) {
              setConflictsOpen(true);
              showNotice('error', t('Task modified on server. Resolve conflict to continue.'));
              return;
            }
            showNotice('error', t('Could not update task: {error}', { error: formatError(err) }));
          },
        },
      );
    },
    [updateTodoMutation, showNotice],
  );

  const handleDeleteTodo = useCallback(
    (params: { uid: string; calendarId: string; etag: string | null }) => {
      const name = todos.find((todo) => todo.uid === params.uid && todo.calendarId === params.calendarId)?.summary ?? '';
      deleteTodoMutation.mutate(
        {
          uid: params.uid,
          query: {
            calendarId: params.calendarId,
            etag: params.etag ?? undefined,
          },
        },
        {
          onSuccess: (deleted) => offerUndo(deleted.undoToken, name),
          onError: (err) => {
            if (err instanceof ApiClientError && err.status === 409) {
              setConflictsOpen(true);
              showNotice('error', t('Task modified on server. Resolve conflict to continue.'));
              return;
            }
            showNotice('error', t('Could not delete task: {error}', { error: formatError(err) }));
          },
        },
      );
    },
    [deleteTodoMutation, todos, offerUndo, showNotice],
  );

  const handleChangeEventTime = (event: EventOccurrenceDto, range: EventTimes) => {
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
        showNotice('error', t('Could not reschedule event: {error}', { error: formatError(err) }));
      },
    });
  };

  const handleTimeBlock = useCallback(
    (source: DraggedTodoPayload, range?: EventTimes) => {
      const todo = todos.find((item) => item.uid === source.uid && item.calendarId === source.calendarId);
      if (!todo || todo.syncStatus !== 'synced' || todo.status === 'COMPLETED' || todo.status === 'CANCELLED') {
        showNotice('error', t('This task is no longer available for scheduling.'));
        return;
      }
      const preferredCal = calendarsById.get(todo.calendarId);
      const targetCal =
        preferredCal?.visible && preferredCal.supportsVevent && !preferredCal.readOnly
          ? preferredCal
          : eventCalendars.find((c) => c.visible && c.supportsVevent && !c.readOnly);

      if (!targetCal) {
        showNotice('error', t('Show a writable event calendar to schedule a task.'));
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
            showNotice('info', t('Time-blocked "{task}" on {calendar}.', { task: todo.summary, calendar: targetCal.displayName })),
          onError: (err) => showNotice('error', t('Time-block failed: {error}', { error: formatError(err) })),
        },
      );
    },
    [todos, eventCalendars, calendarsById, anchorDateKey, timezone, timeBlockMutation, showNotice],
  );

  const handleResolveConflict = useCallback(
    (objectId: string, resolution: ConflictResolution) => {
      const deleted = conflicts.find((c) => c.objectId === objectId)?.remoteState === 'deleted';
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
                ? t('Conflict resolved: kept local version.')
                : resolution === 'keep_both' ? t('Conflict resolved: kept both versions.')
                  : deleted ? t('Conflict resolved: accepted the deletion.')
                    : t('Conflict resolved: restored server version.'),
            );
          },
          onError: (err) => {
            setResolvingObjectId(null);
            setConflictError(err instanceof ApiClientError && err.status === 409
              ? t('The item changed again in the meantime. Compare the versions and choose once more.')
              : formatError(err));
          },
        },
      );
    },
    [conflicts, resolveConflictMutation, showNotice],
  );

  useKeyboardShortcuts({
    enabled: !modalState.open && !conflictsOpen && !drawer && !searchOpen && !calendarNameTarget && !importOpen,
    onSearch: () => setSearchOpen(true),
    onNewEvent: () => openNewEventModal(),
    onToday: () => handleNavigate('today'),
    onSwitchView: handleChangeView,
    onPrevious: () => handleNavigate('prev'),
    onNext: () => handleNavigate('next'),
    onCopy: copyFocusedEvent,
    onPaste: pasteEvent,
  });

  const undoNotice = (
    <UndoNotice offer={undoOffer} undo={undoMutation} onClose={closeUndo} onRestored={(restored) => {
      setUndoOffer((current) => current?.token === restored.token ? null : current);
      showNotice('info', t('Restored "{name}".', { name: restored.name }));
    }} />
  );

  return (
    <div className='h-dvh flex flex-col overflow-hidden bg-slate-50'>
      <TopBar
        account={sessionData.account}
        view={view}
        anchorDateKey={anchorDateKey}
        timezone={timezone}
        isSyncing={isSyncing || sessionData.account.lastSyncStatus === 'syncing'}
        conflictsCount={conflicts.length}
        todoPanelOpen={todoPanelOpen}
        reminders={<ReminderCenter notifications={notifications} timezone={timezone} />}
        onNavigate={handleNavigate}
        onChangeView={handleChangeView}
        onChangeTimezone={handleChangeTimezone}
        onSearch={() => setSearchOpen(true)}
        onSync={handleSync}
        onNewEvent={() => openNewEventModal()}
        onOpenConflicts={() => {
          setConflictError(null);
          setConflictsOpen(true);
        }}
        onOpenCalendars={() => setDrawer('calendars')}
        onToggleTodoPanel={() => docked ? setShowTasks((open) => !open) : setDrawer('tasks')}
        onLogout={() => {
          if (writing) return showNotice('error', t('Wait for changes to finish saving.'));
          if (!unsavedTask || window.confirm(t('Discard unsaved changes?'))) logoutMutation.mutate();
        }}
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
            aria-label={t('Dismiss notification')}
            className='p-0.5 rounded hover:bg-black/5'
          >
            <X className='w-3.5 h-3.5' />
          </button>
        </div>
      )}
      {drawer !== 'tasks' && undoNotice}

      <div className='flex-1 flex min-h-0 overflow-hidden'>
        <SidePanel title='Calendars' docked={docked} open={docked || drawer === 'calendars'} onClose={() => setDrawer(null)}>
          <CalendarSidebar
            accountId={sessionData.account.id}
            calendars={calendars}
            onSetVisibility={async (changes) => {
              const results = await Promise.allSettled(Object.entries(changes).map(([id, visible]) =>
                updateCalendarMutation.mutateAsync({ id, payload: { visible } })));
              const failed = results.find((result) => result.status === 'rejected');
              if (failed) showNotice('error', t('Could not change calendar visibility: {error}', { error: formatError(failed.reason) }));
              return !failed;
            }}
            onEditName={setCalendarNameTarget}
            onImport={importTargets.length ? () => setImportOpen(true) : null}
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

        <main {...swipeHandlers} className='flex-1 flex flex-col min-w-0 min-h-0 bg-white'>
          {view === 'agenda' ? (
            <AgendaView
              todos={todos}
              isUpdatingTodo={updateTodoMutation.isPending}
              isScheduling={timeBlockMutation.isPending}
              onToggleTodo={(todo) => handleUpdateTodo(todo.uid, toggleDonePatch(todo))}
              onScheduleTodo={(todo) => {
                // Agenda can list past days; never schedule into them.
                const day = anchorDateKey < todayDateKey ? todayDateKey : anchorDateKey;
                handleTimeBlock(todo, computeDefaultSlot(day, timezone, todo.estimatedMinutes || 30));
              }}
              days={viewRange.visibleDays}
              todayDateKey={todayDateKey}
              timezone={timezone}
              occurrences={occurrences}
              calendarsById={calendarsById}
              onSelectEvent={handleSelectEvent}
            />
          ) : view === 'month' ? (
            <MonthGridView
              onChangeEventTime={handleChangeEventTime}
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
          {/* The open drawer is modal, so a notice outside it could not be used. */}
          {drawer === 'tasks' && undoNotice}
          <TodoSidebar
            draft={taskDraft}
            notifications={notifications}
            isUpdating={updateTodoMutation.isPending}
            focusObjectId={searchTarget?.componentType === 'VTODO' ? searchTarget.objectId : null}
            onFocusHandled={clearSearchTarget}
            hasTimeGrid={docked && view !== 'month' && view !== 'agenda'}
            todos={todos}
            calendars={taskCalendars}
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

      <BottomNav
        onOpenCalendars={() => setDrawer('calendars')}
        onSearch={() => setSearchOpen(true)}
        onNewEvent={() => openNewEventModal()}
        onOpenTasks={() => setDrawer('tasks')}
      />

      {importOpen && (
        <IcsImportDialog calendars={importTargets} sessionId={sessionData.session.id}
          onClose={() => setImportOpen(false)} />
      )}

      {calendarNameTarget && (
        <CalendarNameDialog target={calendarNameTarget} calendars={calendars}
          sessionId={sessionData.session.id} onClose={() => setCalendarNameTarget(null)} />
      )}

      {searchOpen && (
        <SearchModal sessionId={sessionData.session.id} calendars={calendars} timezone={timezone}
          onClose={() => setSearchOpen(false)} onSelect={handleSearchResult} />
      )}

      <EventModal
        occurrences={occurrences}
        isOpen={modalState.open}
        mode={modalState.open ? modalState.mode : 'create'}
        calendars={eventCalendars}
        timezone={timezone}
        initialEvent={modalState.open && modalState.mode === 'edit' ? modalState.event : null}
        initialDraft={modalState.open && modalState.mode === 'create' ? modalState.draft : null}
        isSaving={createEventMutation.isPending || updateEventMutation.isPending || moveEventMutation.isPending}
        isDeleting={deleteEventMutation.isPending}
        errorMessage={modalError}
        notifications={notifications}
        onClose={() => setModalState({ open: false })}
        onCreate={handleCreateEvent}
        onUpdate={handleUpdateEvent}
        onDelete={handleDeleteEvent}
        onDuplicate={handleDuplicateEvent}
        onCopy={(event) => {
          setModalState({ open: false });
          handleCopyEvent(event);
        }}
        onMove={handleMoveEvent}
      />

      <ConflictModal
        isOpen={conflictsOpen}
        conflicts={conflicts}
        timezone={timezone}
        onRetry={() => void conflictsQuery.refetch()}
        resolvingObjectId={resolvingObjectId}
        errorMessage={conflictError}
        onClose={() => setConflictsOpen(false)}
        onResolve={handleResolveConflict}
      />
    </div>
  );
}
