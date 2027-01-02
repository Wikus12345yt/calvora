import type {
  AccountDto,
  CalendarDto,
  ConflictDto,
  ConnectRequest,
  CreateCalendarRequest,
  CreateEventRequest,
  CreateTodoRequest,
  DeleteEventRequest,
  DeleteTodoQuery,
  EventOccurrenceDto,
  IcsImportConfirmRequest,
  IcsImportPreview,
  IcsImportResult,
  MoveEventRequest,
  RecurrencePreview,
  RecurrencePreviewQuery,
  ResolveConflictRequest,
  SearchParams,
  SearchResponse,
  SessionInfoDto,
  SyncResultDto,
  TimeBlockTodoRequest,
  TodoDto,
  TriggerSyncRequest,
  UndoResult,
  UpdateCalendarRequest,
  UpdateEventRequest,
  UpdatePreferencesRequest,
  UpdateTodoRequest,
} from '@calvora/shared';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api';

async function request<T>(
  path: string,
  init: RequestInit = {},
  readSuccess?: (response: Response) => Promise<T>,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  // File downloads use the same credentials and structured API errors as JSON requests.
  if (response.ok && readSuccess) return readSuccess(response);

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errObj =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? (parsed as { error?: { code?: string; message?: string; details?: unknown } }).error
        : undefined;
    throw new ApiClientError(
      response.status,
      errObj?.code ?? `HTTP_${response.status}`,
      errObj?.message ?? response.statusText ?? 'Request failed',
      errObj?.details,
    );
  }

  return parsed as T;
}

export interface AuthSessionPayload {
  session: SessionInfoDto;
  account: AccountDto;
}

export interface ConnectPayload extends AuthSessionPayload {
  calendars: CalendarDto[];
}

export interface EventsListPayload {
  occurrences: EventOccurrenceDto[];
  syncState: {
    lastSyncedAt: number | null;
    status: AccountDto['lastSyncStatus'];
  };
}

export interface MutateEventPayload {
  event: {
    objectId: string;
    uid: string;
    etag: string | null;
  };
  occurrences: EventOccurrenceDto[];
}

export const authApi = {
  getSession(signal?: AbortSignal): Promise<AuthSessionPayload> {
    return request<AuthSessionPayload>('/auth/session', { signal });
  },
  connect(payload: ConnectRequest): Promise<ConnectPayload> {
    return request<ConnectPayload>('/auth/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  logout(): Promise<void> {
    return request<void>('/auth/logout', { method: 'POST' });
  },
  updatePreferences(payload: UpdatePreferencesRequest): Promise<{ session: SessionInfoDto }> {
    return request<{ session: SessionInfoDto }>('/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
};

export const calendarsApi = {
  previewImport(calendarId: string, ics: string, signal?: AbortSignal): Promise<IcsImportPreview> {
    return request<IcsImportPreview>(`/calendars/${encodeURIComponent(calendarId)}/import/preview`, {
      method: 'POST', body: JSON.stringify({ ics }), signal,
      cache: 'no-store', redirect: 'error',
    });
  },
  confirmImport(calendarId: string, payload: IcsImportConfirmRequest): Promise<IcsImportResult> {
    return request<IcsImportResult>(`/calendars/${encodeURIComponent(calendarId)}/import`, {
      method: 'POST', body: JSON.stringify(payload),
      cache: 'no-store', redirect: 'error',
    });
  },
  exportIcs(calendarId: string, objectId: string | undefined, signal: AbortSignal): Promise<Blob> {
    const eventPath = objectId === undefined ? '' : `/events/${encodeURIComponent(objectId)}`;
    const path = `/calendars/${encodeURIComponent(calendarId)}${eventPath}/export.ics`;
    return request<Blob>(path, {
      signal,
      cache: 'no-store',
      headers: { Accept: 'text/calendar' },
    }, async response => {
      const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
      if (response.status !== 200 || mime !== 'text/calendar') {
        throw new ApiClientError(response.status, 'INVALID_EXPORT', 'The server did not return an iCalendar file.');
      }
      const file = await response.blob();
      if (file.size === 0) {
        throw new ApiClientError(response.status, 'EMPTY_EXPORT', 'The downloaded calendar file was empty.');
      }
      return file;
    });
  },
  create(payload: CreateCalendarRequest): Promise<{ calendar: CalendarDto }> {
    return request('/calendars', { method: 'POST', body: JSON.stringify(payload) });
  },
  list(): Promise<{ calendars: CalendarDto[] }> {
    return request<{ calendars: CalendarDto[] }>('/calendars');
  },
  update(id: string, payload: UpdateCalendarRequest): Promise<{ calendar: CalendarDto }> {
    return request<{ calendar: CalendarDto }>(`/calendars/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
};

export function searchCalendar(params: SearchParams, signal: AbortSignal): Promise<SearchResponse> {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) qs.set(key, String(value));
  return request<SearchResponse>(`/search?${qs}`, { signal });
}

export const syncApi = {
  trigger(payload: Partial<TriggerSyncRequest> = {}): Promise<SyncResultDto> {
    return request<SyncResultDto>('/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

export const eventsApi = {
  list(params: {
    start: string;
    end: string;
    tz: string;
    calendarIds?: string[];
  }): Promise<EventsListPayload> {
    const qs = new URLSearchParams({
      start: params.start,
      end: params.end,
      tz: params.tz,
    });
    if (params.calendarIds && params.calendarIds.length > 0) {
      qs.set('calendarIds', params.calendarIds.join(','));
    }
    return request<EventsListPayload>(`/events?${qs.toString()}`);
  },
  create(payload: CreateEventRequest): Promise<MutateEventPayload> {
    return request<MutateEventPayload>('/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  update(uid: string, payload: UpdateEventRequest): Promise<MutateEventPayload> {
    return request<MutateEventPayload>(`/events/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  move(uid: string, payload: MoveEventRequest): Promise<{ event: MutateEventPayload['event'] & { calendarId: string } }> {
    return request(`/events/${encodeURIComponent(uid)}/move`, { method: 'POST', body: JSON.stringify(payload) });
  },
  previewRecurrence(query: RecurrencePreviewQuery, signal?: AbortSignal): Promise<RecurrencePreview> {
    return request(`/events/recurrence-preview?${new URLSearchParams(query)}`, { signal });
  },
  remove(uid: string, query: DeleteEventRequest): Promise<{ deleted: boolean; undoToken?: string }> {
    const qs = new URLSearchParams({ calendarId: query.calendarId });
    if (query.etag) qs.set('etag', query.etag);
    if (query.scope) qs.set('scope', query.scope);
    if (query.recurrenceId) qs.set('recurrenceId', query.recurrenceId);
    return request<{ deleted: boolean; undoToken?: string }>(
      `/events/${encodeURIComponent(uid)}?${qs.toString()}`,
      { method: 'DELETE' },
    );
  },
};

export const todosApi = {
  list(status: 'open' | 'completed' | 'all' = 'all'): Promise<{ todos: TodoDto[] }> {
    const qs = new URLSearchParams({ status });
    return request<{ todos: TodoDto[] }>(`/todos?${qs.toString()}`);
  },
  create(payload: CreateTodoRequest): Promise<{ todo: TodoDto }> {
    return request<{ todo: TodoDto }>('/todos', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  update(uid: string, payload: UpdateTodoRequest): Promise<{ todo: TodoDto }> {
    return request<{ todo: TodoDto }>(`/todos/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  remove(uid: string, query: DeleteTodoQuery): Promise<{ deleted: boolean; undoToken?: string }> {
    const qs = new URLSearchParams({ calendarId: query.calendarId });
    if (query.etag) qs.set('etag', query.etag);
    return request<{ deleted: boolean; undoToken?: string }>(`/todos/${encodeURIComponent(uid)}?${qs.toString()}`, {
      method: 'DELETE',
    });
  },
  timeBlock(
    uid: string,
    payload: TimeBlockTodoRequest,
  ): Promise<{
    event: { objectId: string; uid: string; etag: string | null };
    occurrence: EventOccurrenceDto | null;
    todo: TodoDto;
  }> {
    return request(`/todos/${encodeURIComponent(uid)}/time-block`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

export function undoDelete(token: string): Promise<UndoResult> {
  return request<UndoResult>('/undo', { method: 'POST', body: JSON.stringify({ token }) });
}

export const conflictsApi = {
  list(): Promise<{ conflicts: ConflictDto[] }> {
    return request<{ conflicts: ConflictDto[] }>('/conflicts');
  },
  resolve(
    objectId: string,
    payload: ResolveConflictRequest,
  ): Promise<{ resolved: boolean; objectId: string; resolution: string }> {
    return request(`/conflicts/${encodeURIComponent(objectId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
