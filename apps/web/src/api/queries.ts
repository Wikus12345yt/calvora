import { mutationOptions, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CalendarDto,
  ConnectRequest,
  CreateEventRequest,
  CreateTodoRequest,
  DeleteEventRequest,
  DeleteTodoQuery,
  EventOccurrenceDto,
  IcsImportConfirmRequest,
  MoveEventRequest,
  RecurrencePreviewQuery,
  ResolveConflictRequest,
  TimeBlockTodoRequest,
  TodoDto,
  TriggerSyncRequest,
  UpdateCalendarRequest,
  UpdateEventRequest,
  UpdatePreferencesRequest,
  UpdateTodoRequest,
} from '@calvora/shared';
import {
  ApiClientError,
  authApi,
  calendarsApi,
  conflictsApi,
  eventsApi,
  syncApi,
  todosApi,
  undoDelete,
  type AuthSessionPayload,
  type EventsListPayload,
} from './client';
import { reminderHistory } from '../lib/reminder-history';

export const queryKeys = {
  session: ['session'] as const,
  calendars: ['calendars'] as const,
  eventsAll: ['events'] as const,
  events: (start: string, end: string, tz: string, calendarIdsKey: string) =>
    ['events', { start, end, tz, calendarIdsKey }] as const,
  todosAll: ['todos'] as const,
  todos: (status: 'open' | 'completed' | 'all') => ['todos', { status }] as const,
  searchAll: ['search'] as const,
  search: (sessionId: string) => ['search', sessionId] as const,
  conflicts: ['conflicts'] as const,
};

function clearWorkspace(qc: QueryClient) {
  for (const queryKey of [queryKeys.calendars, queryKeys.eventsAll, queryKeys.todosAll, queryKeys.conflicts, queryKeys.searchAll]) {
    qc.removeQueries({ queryKey });
  }
}

export function useSessionQuery() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: async ({ signal }) => {
      let session: AuthSessionPayload | null;
      try {
        session = await authApi.getSession(signal);
      } catch (err) {
        if (!(err instanceof ApiClientError && err.status === 401)) throw err;
        session = null;
      }
      // A cookie can expire or be replaced in another tab without an explicit logout here.
      const previous = qc.getQueryData<AuthSessionPayload | null>(queryKeys.session);
      if (!signal.aborted && previous && previous.session.id !== session?.session.id) clearWorkspace(qc);
      return session;
    },
    retry: false,
    staleTime: 60_000,
  });
}

export function useConnectMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ConnectRequest) => authApi.connect(payload),
    onSuccess: async (data) => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      clearWorkspace(qc);
      qc.setQueryData<{ calendars: CalendarDto[] }>(queryKeys.calendars, {
        calendars: data.calendars,
      });
      qc.setQueryData<AuthSessionPayload | null>(queryKeys.session, {
        session: data.session,
        account: data.account,
      });
    },
  });
}

export function useLogoutMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => authApi.logout(),
    onSuccess: async () => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      const accountId = qc.getQueryData<AuthSessionPayload | null>(queryKeys.session)?.account.id;
      if (accountId) reminderHistory.clear(accountId);
      clearWorkspace(qc);
      qc.setQueryData<AuthSessionPayload | null>(queryKeys.session, null);
    },
  });
}

export function useUpdatePreferencesMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdatePreferencesRequest) => authApi.updatePreferences(payload),
    onMutate: async (payload) => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      const prev = qc.getQueryData<AuthSessionPayload | null>(queryKeys.session);
      if (prev) {
        qc.setQueryData<AuthSessionPayload | null>(queryKeys.session, {
          ...prev,
          session: {
            ...prev.session,
            ...(payload.userTimezone ? { userTimezone: payload.userTimezone } : {}),
            ...(payload.defaultView ? { defaultView: payload.defaultView } : {}),
          },
        });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      const previous = ctx?.prev;
      if (previous) {
        qc.setQueryData<AuthSessionPayload | null>(queryKeys.session, (cur) =>
          cur?.session.id === previous.session.id ? previous : cur,
        );
      }
    },
    onSuccess: (data) => {
      qc.setQueryData<AuthSessionPayload | null>(queryKeys.session, (cur) =>
        cur?.session.id === data.session.id ? { ...cur, session: data.session } : cur,
      );
    },
  });
}

export function useCalendarsQuery() {
  return useQuery({
    queryKey: queryKeys.calendars,
    queryFn: () => calendarsApi.list(),
    staleTime: 30_000,
  });
}

// Collection writes must be confirmed by CalDAV before a new name is shown.
export function useSaveCalendarNameMutation(sessionId: string) {
  const qc = useQueryClient();
  const current = () => qc.getQueryData<AuthSessionPayload>(queryKeys.session)?.session.id === sessionId;
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: ({ id, displayName }: { id: string | null; displayName: string }) =>
      id === null ? calendarsApi.create({ displayName }) : calendarsApi.update(id, { displayName }),
    onSuccess: async () => {
      if (!current()) return;
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.calendars }),
        qc.invalidateQueries({ queryKey: queryKeys.search(sessionId) }),
      ]);
    },
    onError: (error) => {
      if (current() && error instanceof ApiClientError && error.code === 'UNAUTHORIZED') {
        void qc.invalidateQueries({ queryKey: queryKeys.session });
      }
    },
  });
}

export function useIcsImport(sessionId: string) {
  const qc = useQueryClient();
  const current = () => qc.getQueryData<AuthSessionPayload | null>(queryKeys.session)?.session.id === sessionId;
  const onError = (error: Error) => {
    if (current() && error instanceof ApiClientError && error.status === 401) {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    }
  };

  // Never queue a private file for later transmission or retry an uncertain create.
  // Discard the mutation's copy of the upload as soon as its observer detaches.
  const policy = { retry: false, networkMode: 'always', gcTime: 0, onError } as const;
  const preview = useMutation({
    ...policy,
    mutationFn: ({ id, ics, signal }: { id: string; ics: string; signal: AbortSignal }) =>
      calendarsApi.previewImport(id, ics, signal),
  });
  const confirm = useMutation({
    ...policy,
    mutationFn: ({ id, payload }: { id: string; payload: IcsImportConfirmRequest }) =>
      calendarsApi.confirmImport(id, payload),
    onSettled: (_result, error) => {
      if (!current() || (error instanceof ApiClientError && error.status === 401)) return;
      // Some resources may already be saved even if the response was interrupted.
      for (const queryKey of [queryKeys.calendars, queryKeys.eventsAll, queryKeys.todosAll,
        queryKeys.search(sessionId), queryKeys.conflicts]) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
  return { preview, confirm };
}

type CalendarPreferences = Pick<UpdateCalendarRequest, 'visible' | 'color'>;

export function useUpdateCalendarMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: CalendarPreferences }) =>
      calendarsApi.update(id, payload),
    onMutate: async ({ id, payload }) => {
      await qc.cancelQueries({ queryKey: queryKeys.calendars });
      const sessionId = qc.getQueryData<AuthSessionPayload>(queryKeys.session)?.session.id;
      const prev = qc.getQueryData<{ calendars: CalendarDto[] }>(queryKeys.calendars);
      if (prev) {
        qc.setQueryData<{ calendars: CalendarDto[] }>(queryKeys.calendars, {
          calendars: prev.calendars.map((cal) => (cal.id === id ? { ...cal, ...payload } : cal)),
        });
      }
      return { previous: prev?.calendars.find(cal => cal.id === id), sessionId };
    },
    onError: (_err, { id, payload }, ctx) => {
      const previous = ctx?.previous;
      if (!previous || ctx.sessionId !== qc.getQueryData<AuthSessionPayload>(queryKeys.session)?.session.id) return;
      // Only roll back the changed preferences, not another write's confirmed name or collection.
      qc.setQueryData<{ calendars: CalendarDto[] }>(queryKeys.calendars, data => data && ({
        calendars: data.calendars.map(cal => cal.id !== id ? cal : {
          ...cal,
          color: cal.color === payload.color ? previous.color : cal.color,
          visible: cal.visible === payload.visible ? previous.visible : cal.visible,
        }),
      }));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.calendars });
      void qc.invalidateQueries({ queryKey: queryKeys.eventsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.searchAll });
    },
  });
}

export function useEventsQuery(
  start: string,
  end: string,
  tz: string,
  calendarIds: string[],
) {
  const calendarIdsKey = [...calendarIds].sort().join(',');
  return useQuery({
    queryKey: queryKeys.events(start, end, tz, calendarIdsKey),
    queryFn: () =>
      eventsApi.list({
        start,
        end,
        tz,
        calendarIds,
      }),
    enabled: calendarIds.length > 0,
    placeholderData: (prev) => prev,
    staleTime: 15_000,
  });
}

async function addOptimisticEvent(qc: QueryClient, payload: CreateEventRequest) {
  await qc.cancelQueries({ queryKey: queryKeys.eventsAll });
  const snapshots = qc.getQueriesData<EventsListPayload>({ queryKey: queryKeys.eventsAll, type: 'active' });
  const tempId = `optimistic-${Date.now()}`;
  const startUtcMs = Date.parse(payload.start);
  const endUtcMs = Date.parse(payload.end);
  const optimisticOccurrence: EventOccurrenceDto = {
    id: tempId,
    objectId: tempId,
    calendarId: payload.calendarId,
    uid: tempId,
    etag: null,
    syncStatus: 'pending_create',
    summary: payload.summary,
    description: payload.description ?? null,
    location: payload.location ?? null,
    status: payload.status ?? 'CONFIRMED',
    isAllDay: payload.isAllDay ?? false,
    timezone: payload.timezone ?? 'UTC',
    start: payload.start,
    end: payload.end,
    startUtcMs,
    endUtcMs,
    isRecurring: Boolean(payload.rrule),
    recurrenceId: null,
    rrule: payload.rrule ?? null,
    linkedTodoUid: payload.linkedTodoUid ?? null,
    reminderMinutes: payload.reminderMinutes ?? [],
    otherAlarms: 0,
  };

  for (const [key, data] of snapshots) {
    if (!data) continue;
    qc.setQueryData<EventsListPayload>(key, {
      ...data,
      occurrences: [...data.occurrences, optimisticOccurrence].sort(
        (a, b) => a.startUtcMs - b.startUtcMs,
      ),
    });
  }

  return tempId;
}

function removeOptimisticEvent(qc: QueryClient, tempId?: string) {
  if (!tempId) return;
  qc.setQueriesData<EventsListPayload>({ queryKey: queryKeys.eventsAll }, (data) => data && ({
    ...data,
    occurrences: data.occurrences.filter((occ) => occ.id !== tempId),
  }));
}

export function useCreateEventMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateEventRequest) => eventsApi.create(payload),
    onMutate: (payload) => addOptimisticEvent(qc, payload),
    onError: (_err, _vars, tempId) => removeOptimisticEvent(qc, tempId),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.eventsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

/** Identifiers of one series share a format that sorts by time. */
function isFollowing(occ: EventOccurrenceDto, recurrenceId: string | null | undefined): boolean {
  return Boolean(occ.recurrenceId && recurrenceId && occ.recurrenceId >= recurrenceId);
}

export function useUpdateEventMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uid, payload }: { uid: string; payload: UpdateEventRequest }) =>
      eventsApi.update(uid, payload),
    onMutate: async ({ uid, payload }) => {
      await qc.cancelQueries({ queryKey: queryKeys.eventsAll });
      const snapshots = qc.getQueriesData<EventsListPayload>({ queryKey: queryKeys.eventsAll });

      for (const [key, data] of snapshots) {
        if (!data) continue;
        qc.setQueryData<EventsListPayload>(key, {
          ...data,
          occurrences: data.occurrences.map((occ) => {
            if (occ.uid !== uid || occ.calendarId !== payload.calendarId) return occ;
            if (
              payload.scope === 'this' &&
              payload.recurrenceId &&
              occ.recurrenceId !== payload.recurrenceId
            ) {
              return occ;
            }
            const following = payload.scope === 'following';
            if (following && !isFollowing(occ, payload.recurrenceId)) return occ;
            // The new dates are those of the selected occurrence; the server moves the later ones.
            const moves = !following || occ.recurrenceId === payload.recurrenceId;
            const nextStart = (moves && payload.start) || occ.start;
            const nextEnd = (moves && payload.end) || occ.end;
            return {
              ...occ,
              summary: payload.summary ?? occ.summary,
              description:
                payload.description !== undefined ? payload.description : occ.description,
              location: payload.location !== undefined ? payload.location : occ.location,
              status: payload.status !== undefined ? payload.status : occ.status,
              reminderMinutes: payload.reminderMinutes ?? occ.reminderMinutes,
              isAllDay: (moves ? payload.isAllDay : undefined) ?? occ.isAllDay,
              timezone: payload.timezone ?? occ.timezone,
              rrule: payload.rrule !== undefined ? payload.rrule : occ.rrule,
              isRecurring:
                payload.rrule !== undefined ? Boolean(payload.rrule) : occ.isRecurring,
              start: nextStart,
              end: nextEnd,
              startUtcMs: Date.parse(nextStart),
              endUtcMs: Date.parse(nextEnd),
              syncStatus: 'pending_update',
            };
          }),
        });
      }

      return { snapshots };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.snapshots) {
        for (const [key, data] of ctx.snapshots) {
          qc.setQueryData(key, data);
        }
      }
      if (err instanceof ApiClientError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.eventsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

export function useDeleteEventMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uid, query }: { uid: string; query: DeleteEventRequest }) =>
      eventsApi.remove(uid, query),
    onMutate: async ({ uid, query }) => {
      await qc.cancelQueries({ queryKey: queryKeys.eventsAll });
      const snapshots = qc.getQueriesData<EventsListPayload>({ queryKey: queryKeys.eventsAll });

      for (const [key, data] of snapshots) {
        if (!data) continue;
        qc.setQueryData<EventsListPayload>(key, {
          ...data,
          occurrences: data.occurrences.filter((occ) => {
            if (occ.uid !== uid || occ.calendarId !== query.calendarId) return true;
            if (query.scope === 'this' && query.recurrenceId) {
              return occ.recurrenceId !== query.recurrenceId;
            }
            if (query.scope === 'following') return !isFollowing(occ, query.recurrenceId);
            return false;
          }),
        });
      }

      return { snapshots };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.snapshots) {
        for (const [key, data] of ctx.snapshots) {
          qc.setQueryData(key, data);
        }
      }
      if (err instanceof ApiClientError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.eventsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

// Never optimistic: the event leaves its calendar only after the server confirms the copy.
export function useMoveEventMutation() {
  const qc = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ uid, payload }: { uid: string; payload: MoveEventRequest }) => eventsApi.move(uid, payload),
    onSettled: () => {
      for (const queryKey of [queryKeys.eventsAll, queryKeys.conflicts, queryKeys.searchAll]) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
}

// Kept apart from the event lists, which optimistic updates rewrite by key.
export function useRecurrencePreviewQuery(query: RecurrencePreviewQuery) {
  return useQuery({
    queryKey: ['recurrence-preview', query],
    queryFn: ({ signal }) => eventsApi.previewRecurrence(query, signal),
    retry: false,
    gcTime: 0,
  });
}

export function useTodosQuery() {
  return useQuery({
    queryKey: queryKeys.todos('all'),
    queryFn: () => todosApi.list('all'),
    staleTime: 15_000,
  });
}

export function useCreateTodoMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateTodoRequest) => todosApi.create(payload),
    onMutate: async (payload) => {
      await qc.cancelQueries({ queryKey: queryKeys.todosAll });
      const prev = qc.getQueryData<{ todos: TodoDto[] }>(queryKeys.todos('all'));
      if (prev) {
        const tempId = `optimistic-todo-${Date.now()}`;
        const optimisticTodo: TodoDto = {
          id: tempId,
          objectId: tempId,
          calendarId: payload.calendarId,
          uid: tempId,
          etag: null,
          syncStatus: 'pending_create',
          summary: payload.summary,
          description: payload.description ?? null,
          status: payload.status ?? 'NEEDS-ACTION',
          priority: payload.priority ?? 0,
          percentComplete: payload.status === 'COMPLETED' ? 100 : 0,
          due: payload.due ?? null,
          dueAtUtc: payload.due ? Date.parse(payload.due) : null,
          dueIsAllDay: Boolean(payload.due && payload.dueIsAllDay),
          dtstartUtc: null,
          completedAtUtc: null,
          estimatedMinutes: payload.estimatedMinutes ?? 30,
          categories: payload.categories ?? [],
          reminderMinutes: payload.reminderMinutes ?? [],
          otherAlarms: 0,
        };
        qc.setQueryData<{ todos: TodoDto[] }>(queryKeys.todos('all'), {
          todos: [optimisticTodo, ...prev.todos],
        });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(queryKeys.todos('all'), ctx.prev);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.todosAll });
    },
  });
}

export function useUpdateTodoMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uid, payload }: { uid: string; payload: UpdateTodoRequest }) =>
      todosApi.update(uid, payload),
    onMutate: async ({ uid, payload }) => {
      await qc.cancelQueries({ queryKey: queryKeys.todosAll });
      const prev = qc.getQueryData<{ todos: TodoDto[] }>(queryKeys.todos('all'));
      if (prev) {
        qc.setQueryData<{ todos: TodoDto[] }>(queryKeys.todos('all'), {
          todos: prev.todos.map((t) => {
            if (t.uid !== uid || t.calendarId !== payload.calendarId) return t;
            const nextStatus = payload.status ?? t.status;
            const nextDue = payload.due !== undefined ? payload.due : t.due;
            return {
              ...t,
              summary: payload.summary ?? t.summary,
              description:
                payload.description !== undefined ? payload.description : t.description,
              status: nextStatus,
              priority: payload.priority ?? t.priority,
              percentComplete:
                payload.percentComplete ??
                (payload.status === 'COMPLETED'
                  ? 100
                  : payload.status === 'NEEDS-ACTION'
                    ? 0
                    : t.percentComplete),
              due: nextDue,
              dueAtUtc: nextDue ? Date.parse(nextDue) : null,
              dueIsAllDay: payload.due === undefined ? t.dueIsAllDay : Boolean(payload.due && payload.dueIsAllDay),
              completedAtUtc: nextStatus === 'COMPLETED' ? Date.now() : null,
              estimatedMinutes: payload.estimatedMinutes ?? t.estimatedMinutes,
              categories: payload.categories ?? t.categories,
              reminderMinutes: nextDue ? payload.reminderMinutes ?? t.reminderMinutes : [],
              syncStatus: 'pending_update',
            };
          }),
        });
      }
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(queryKeys.todos('all'), ctx.prev);
      }
      if (err instanceof ApiClientError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.todosAll });
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

export function useDeleteTodoMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uid, query }: { uid: string; query: DeleteTodoQuery }) =>
      todosApi.remove(uid, query),
    onMutate: async ({ uid, query }) => {
      await qc.cancelQueries({ queryKey: queryKeys.todosAll });
      const prev = qc.getQueryData<{ todos: TodoDto[] }>(queryKeys.todos('all'));
      if (prev) {
        qc.setQueryData<{ todos: TodoDto[] }>(queryKeys.todos('all'), {
          todos: prev.todos.filter((t) => !(t.uid === uid && t.calendarId === query.calendarId)),
        });
      }
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(queryKeys.todos('all'), ctx.prev);
      }
      if (err instanceof ApiClientError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.todosAll });
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

// Never optimistic: the item returns only after the server confirms it.
export function useUndoDeleteMutation() {
  const qc = useQueryClient();
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: (token: string) => undoDelete(token),
    onError: (err) => {
      if (err instanceof ApiClientError && err.code === 'UNAUTHORIZED') {
        void qc.invalidateQueries({ queryKey: queryKeys.session });
      }
    },
    onSettled: () => {
      for (const queryKey of [queryKeys.eventsAll, queryKeys.todosAll, queryKeys.conflicts, queryKeys.searchAll]) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useTimeBlockTodoMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uid, payload }: { uid: string; payload: TimeBlockTodoRequest; summary: string }) =>
      todosApi.timeBlock(uid, payload),
    onMutate: ({ uid, payload, summary }) => addOptimisticEvent(qc, {
      calendarId: payload.targetCalendarId,
      summary,
      start: payload.start,
      end: payload.end,
      timezone: payload.timezone,
      isAllDay: false,
      linkedTodoUid: uid,
    }),
    onError: (_err, _vars, tempId) => removeOptimisticEvent(qc, tempId),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.eventsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.todosAll });
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

export function useConflictsQuery() {
  return useQuery({
    queryKey: queryKeys.conflicts,
    queryFn: () => conflictsApi.list(),
    staleTime: 15_000,
  });
}

export function useResolveConflictMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ objectId, payload }: { objectId: string; payload: ResolveConflictRequest }) =>
      conflictsApi.resolve(objectId, payload),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.conflicts });
      void qc.invalidateQueries({ queryKey: queryKeys.eventsAll });
      void qc.invalidateQueries({ queryKey: queryKeys.todosAll });
    },
  });
}

export function syncMutationOptions(qc: QueryClient) {
  const sessionId = () => qc.getQueryData<AuthSessionPayload | null>(queryKeys.session)?.session.id;
  return mutationOptions({
    mutationFn: (payload: Partial<TriggerSyncRequest> = {}) => syncApi.trigger(payload),
    onMutate: sessionId,
    onSuccess: (_result, _payload, startedBy) => {
      if (!startedBy || startedBy !== sessionId()) return;

      // Sync itself is still pending. If a write started mid-sync, mark data stale
      // without replacing its optimistic values before settlement or the next sync.
      const refetchType = qc.isMutating() > 1 ? 'none' : 'active';
      for (const queryKey of [
        queryKeys.session, queryKeys.calendars, queryKeys.eventsAll, queryKeys.todosAll, queryKeys.search(startedBy),
      ]) {
        void qc.invalidateQueries({ queryKey, refetchType });
      }
      // The response contains a total, not the IDs of newly conflicted objects.
      return qc.invalidateQueries({ queryKey: queryKeys.conflicts });
    },
  });
}

export function useSyncMutation() {
  return useMutation(syncMutationOptions(useQueryClient()));
}
