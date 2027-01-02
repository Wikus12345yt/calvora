import crypto from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type {
  CreateTodoRequest,
  DeleteTodoQuery,
  EventOccurrenceDto,
  ListTodosQuery,
  TimeBlockTodoRequest,
  TodoDto,
  TodoStatus,
  UpdateTodoRequest,
} from '@calvora/shared';
import type { Db } from '../db/client.js';
import {
  calendarObjects,
  calendars,
  todos,
  type AccountRow,
  type CalendarRow,
  type TodoRow,
} from '../db/schema.js';
import { CaldavPreconditionError } from '../caldav/errors.js';
import { readTodoReminders } from '../ics/alarms.js';
import { createTodoIcs, mutateTodoIcs } from '../ics/mutator.js';
import { dueIsDate } from '../ics/parser.js';
import { createClientForAccount } from './sync.service.js';
import { markObjectConflict, upsertCalendarObjectWithProjection } from './projection.js';
import { createEvent, type ServiceClientOptions } from './event.service.js';
import { offerUndo } from './undo.service.js';
import { EtagConflictError, NotFoundError, ValidationError } from './errors.js';

function buildObjectHref(calendarHref: string, uid: string): string {
  const base = calendarHref.endsWith('/') ? calendarHref : `${calendarHref}/`;
  return `${base}${encodeURIComponent(uid)}.ics`;
}

function assertCalendarOwnership(db: Db, accountId: string, calendarId: string): CalendarRow {
  const cal = db
    .select()
    .from(calendars)
    .where(and(eq(calendars.id, calendarId), eq(calendars.accountId, accountId)))
    .get();
  if (!cal) {
    throw new NotFoundError('Calendar not found');
  }
  return cal;
}

function toTodoDto(row: TodoRow, etag: string | null, syncStatus: string, rawIcs: string): TodoDto {
  let categories: string[] = [];
  try {
    const parsed = JSON.parse(row.categoriesJson ?? '[]') as unknown;
    if (Array.isArray(parsed)) {categories = parsed.filter((v): v is string => typeof v === 'string');}
  } catch {
    categories = [];
  }
  return {
    id: row.id,
    objectId: row.objectId,
    calendarId: row.calendarId,
    uid: row.uid,
    etag,
    syncStatus: syncStatus as TodoDto['syncStatus'],
    summary: row.summary,
    description: row.description,
    status: row.status as TodoStatus,
    priority: row.priority,
    percentComplete: row.percentComplete,
    due: row.dueAtUtc !== null ? new Date(row.dueAtUtc).toISOString() : null,
    dueAtUtc: row.dueAtUtc,
    dueIsAllDay: row.dueAtUtc !== null && dueIsDate(rawIcs),
    dtstartUtc: row.dtstartUtc,
    completedAtUtc: row.completedAtUtc,
    estimatedMinutes: row.estimatedMinutes ?? 30,
    categories,
    ...readTodoReminders(rawIcs),
  };
}

export function listTodos(db: Db, accountId: string, query: ListTodosQuery): TodoDto[] {
  const accountCalendars = db
    .select()
    .from(calendars)
    .where(eq(calendars.accountId, accountId))
    .all();
  const requestedIds = query.calendarIds
    ? query.calendarIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : query.calendarId
      ? [query.calendarId]
      : null;
  const calendarIds = requestedIds
    ? accountCalendars.filter((c) => requestedIds.includes(c.id)).map((c) => c.id)
    : accountCalendars.map((c) => c.id);

  if (calendarIds.length === 0) return [];

  const rows = db
    .select({
      todo: todos,
      etag: calendarObjects.etag,
      syncStatus: calendarObjects.syncStatus,
      rawIcs: calendarObjects.rawIcs,
    })
    .from(todos)
    .innerJoin(calendarObjects, eq(todos.objectId, calendarObjects.id))
    .where(inArray(todos.calendarId, calendarIds))
    .orderBy(asc(todos.dueAtUtc), asc(todos.summary))
    .all();

  const statusFilter = query.status;
  const effectiveStatus = query.includeCompleted ? 'all' : statusFilter;
  return rows
    .filter((r) => {
      if (effectiveStatus === 'all') return true;
      if (effectiveStatus === 'completed') return r.todo.status === 'COMPLETED';
      if (effectiveStatus === 'open') return r.todo.status !== 'COMPLETED' && r.todo.status !== 'CANCELLED';
      return r.todo.status === effectiveStatus;
    })
    .map((r) => toTodoDto(r.todo, r.etag, r.syncStatus, r.rawIcs));
}

export async function createTodo(
  db: Db,
  account: AccountRow,
  input: CreateTodoRequest,
  options: ServiceClientOptions,
): Promise<TodoDto> {
  const calendar = assertCalendarOwnership(db, account.id, input.calendarId);
  if (calendar.readOnly) {
    throw new ValidationError('Calendar is read-only');
  }
  // Same session draft and payload retry the same conditional CalDAV create.
  // Never overwrite an existing resource, even if a previous PUT lost its response.
  const uid = input.requestId
    ? crypto.createHash('sha256').update(JSON.stringify([account.id, input])).digest('hex')
    : crypto.randomUUID();
  if (input.requestId) {
    const existing = db.select({ todo: todos, object: calendarObjects }).from(todos)
      .innerJoin(calendarObjects, eq(todos.objectId, calendarObjects.id))
      .where(and(eq(todos.calendarId, calendar.id), eq(todos.uid, uid))).get();
    if (existing) {
      const { todo, object } = existing;
      return toTodoDto(todo, object.etag, object.syncStatus, object.rawIcs);
    }
  }
  const rawIcs = createTodoIcs({
    uid,
    summary: input.summary,
    description: input.description ?? null,
    status: input.status,
    priority: input.priority,
    due: input.due ?? null,
    dueIsAllDay: input.dueIsAllDay,
    estimatedMinutes: input.estimatedMinutes,
    categories: input.categories,
    reminderMinutes: input.reminderMinutes,
  });

  const href = buildObjectHref(calendar.href, uid);
  const client = options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);
  const putResult = await client.putObject(href, rawIcs, { ifNoneMatch: true });

  let finalEtag = putResult.etag;
  if (!finalEtag) {
    try {
      finalEtag = (await client.getObject(href)).etag;
    } catch {
      finalEtag = null;
    }
  }

  const stored = upsertCalendarObjectWithProjection(db, {
    calendarId: calendar.id,
    href,
    etag: finalEtag,
    rawIcs,
    calendarTimezone: calendar.timezone ?? 'UTC',
    syncStatus: 'synced',
  });

  const row = db.select().from(todos).where(eq(todos.objectId, stored.objectId)).get()!;
  return toTodoDto(row, stored.etag, 'synced', rawIcs);
}

export async function updateTodo(
  db: Db,
  account: AccountRow,
  uid: string,
  input: UpdateTodoRequest,
  options: ServiceClientOptions,
): Promise<TodoDto> {
  const calendar = assertCalendarOwnership(db, account.id, input.calendarId);
  if (calendar.readOnly) {
    throw new ValidationError('Calendar is read-only');
  }

  const obj = db
    .select()
    .from(calendarObjects)
    .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.uid, uid)))
    .get();
  if (!obj) {
    throw new NotFoundError('Todo not found');
  }

  const updatedIcs = mutateTodoIcs(obj.rawIcs, {
    summary: input.summary,
    description: input.description,
    status: input.status,
    priority: input.priority,
    percentComplete: input.percentComplete,
    due: input.due,
    dueIsAllDay: input.dueIsAllDay,
    estimatedMinutes: input.estimatedMinutes,
    categories: input.categories,
    reminderMinutes: input.reminderMinutes,
  });

  const expectedEtag = input.etag ?? obj.etag;
  const client = options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);

  let putResult;
  try {
    putResult = await client.putObject(obj.href, updatedIcs, { ifMatch: expectedEtag });
  } catch (err) {
    if (err instanceof CaldavPreconditionError) {
      let remoteEtag: string | null = null;
      let remoteIcs: string | null = null;
      try {
        const remote = await client.getObject(obj.href);
        remoteEtag = remote.etag;
        remoteIcs = remote.rawIcs;
      } catch {
        // ignore
      }
      upsertCalendarObjectWithProjection(db, {
        existingObjectId: obj.id,
        calendarId: calendar.id,
        href: obj.href,
        etag: expectedEtag,
        rawIcs: updatedIcs,
        calendarTimezone: calendar.timezone ?? 'UTC',
        syncStatus: 'conflict',
        conflictRemoteEtag: remoteEtag,
        conflictRemoteIcs: remoteIcs,
      });
      throw new EtagConflictError({
        objectId: obj.id,
        uid,
        expectedEtag,
        remoteEtag,
      });
    }
    throw err;
  }

  let finalEtag = putResult.etag;
  if (!finalEtag) {
    try {
      finalEtag = (await client.getObject(obj.href)).etag;
    } catch {
      finalEtag = expectedEtag;
    }
  }

  const stored = upsertCalendarObjectWithProjection(db, {
    existingObjectId: obj.id,
    calendarId: calendar.id,
    href: obj.href,
    etag: finalEtag,
    rawIcs: updatedIcs,
    calendarTimezone: calendar.timezone ?? 'UTC',
    syncStatus: 'synced',
  });

  const row = db.select().from(todos).where(eq(todos.objectId, stored.objectId)).get()!;
  return toTodoDto(row, stored.etag, 'synced', updatedIcs);
}

export async function deleteTodo(
  db: Db,
  account: AccountRow,
  uid: string,
  query: DeleteTodoQuery,
  options: ServiceClientOptions,
): Promise<{ deleted: true; uid: string; undoToken?: string }> {
  const calendar = assertCalendarOwnership(db, account.id, query.calendarId);
  if (calendar.readOnly) {
    throw new ValidationError('Calendar is read-only');
  }

  const obj = db
    .select()
    .from(calendarObjects)
    .where(and(eq(calendarObjects.calendarId, calendar.id), eq(calendarObjects.uid, uid)))
    .get();
  if (!obj) {
    throw new NotFoundError('Todo not found');
  }

  const expectedEtag = query.etag ?? obj.etag;
  const client = options.client ?? createClientForAccount(account, options.appSecret, options.clientFactory);

  try {
    await client.deleteObject(obj.href, { ifMatch: expectedEtag });
  } catch (err) {
    if (err instanceof CaldavPreconditionError) {
      let remoteEtag: string | null = null;
      let remoteIcs: string | null = null;
      try {
        const remote = await client.getObject(obj.href);
        remoteEtag = remote.etag;
        remoteIcs = remote.rawIcs;
      } catch {
        // ignore
      }
      markObjectConflict(db, obj.id, remoteEtag, remoteIcs);
      throw new EtagConflictError({
        objectId: obj.id,
        uid,
        expectedEtag,
        remoteEtag,
      });
    }
    throw err;
  }

  db.delete(calendarObjects).where(eq(calendarObjects.id, obj.id)).run();
  return { deleted: true, uid, ...offerUndo(db, account.id, obj, expectedEtag, null) };
}

export async function timeBlockTodo(
  db: Db,
  account: AccountRow,
  uid: string,
  input: TimeBlockTodoRequest,
  targetTimezone: string,
  options: ServiceClientOptions,
): Promise<{ event: { objectId: string; uid: string; etag: string | null }; occurrence: EventOccurrenceDto; todo: TodoDto }> {
  const accountCals = db
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.accountId, account.id))
    .all();
  const accountCalIds = accountCals.map((c) => c.id);
  if (accountCalIds.length === 0) {
    throw new NotFoundError('Todo not found');
  }

  const todoRow = db
    .select({
      todo: todos,
      etag: calendarObjects.etag,
      syncStatus: calendarObjects.syncStatus,
      rawIcs: calendarObjects.rawIcs,
    })
    .from(todos)
    .innerJoin(calendarObjects, eq(todos.objectId, calendarObjects.id))
    .where(and(
      eq(todos.uid, uid),
      inArray(todos.calendarId, accountCalIds),
      input.sourceCalendarId ? eq(todos.calendarId, input.sourceCalendarId) : undefined,
    ))
    .get();

  if (!todoRow) {
    throw new NotFoundError('Todo not found');
  }

  const created = await createEvent(
    db,
    account,
    {
      calendarId: input.targetCalendarId,
      summary: todoRow.todo.summary,
      description: todoRow.todo.description,
      start: input.start,
      end: input.end,
      isAllDay: false,
      timezone: input.timezone ?? targetTimezone,
      status: 'CONFIRMED',
      linkedTodoUid: todoRow.todo.uid,
    },
    targetTimezone,
    options,
  );

  const occurrence = created.occurrences[0];
  if (!occurrence) {
    throw new Error('Failed to expand newly created time-block event');
  }

  return {
    event: {
      objectId: created.objectId,
      uid: created.uid,
      etag: created.etag,
    },
    occurrence,
    todo: toTodoDto(todoRow.todo, todoRow.etag, todoRow.syncStatus, todoRow.rawIcs),
  };
}
