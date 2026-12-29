import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { SyncStatus } from '@calvora/shared';
import type { Db } from '../db/client.js';
import { calendarObjects, events, todos } from '../db/schema.js';
import { parseCalendarObject } from '../ics/parser.js';

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface UpsertCalendarObjectInput {
  calendarId: string;
  href: string;
  etag: string | null;
  rawIcs: string;
  calendarTimezone?: string;
  syncStatus?: SyncStatus;
  conflictRemoteEtag?: string | null;
  conflictRemoteIcs?: string | null;
  existingObjectId?: string;
}

export interface UpsertCalendarObjectResult {
  objectId: string;
  uid: string;
  componentType: 'VEVENT' | 'VTODO';
  rawIcs: string;
  etag: string | null;
}

export function upsertCalendarObjectWithProjection(
  db: Db,
  input: UpsertCalendarObjectInput,
): UpsertCalendarObjectResult {
  const parsed = parseCalendarObject(input.rawIcs, input.calendarTimezone ?? 'UTC');
  const now = Date.now();
  const contentHash = sha256Hex(input.rawIcs);

  const existing =
    input.existingObjectId !== undefined
      ? db
          .select()
          .from(calendarObjects)
          .where(eq(calendarObjects.id, input.existingObjectId))
          .get()
      : db
          .select()
          .from(calendarObjects)
          .where(
            and(
              eq(calendarObjects.calendarId, input.calendarId),
              eq(calendarObjects.href, input.href),
            ),
          )
          .get();

  const objectId = existing?.id ?? crypto.randomUUID();

  db.transaction((tx) => {
    if (existing) {
      tx.update(calendarObjects)
        .set({
          uid: parsed.uid,
          href: input.href,
          etag: input.etag,
          componentType: parsed.componentType,
          rawIcs: input.rawIcs,
          contentSha256: contentHash,
          syncStatus: input.syncStatus ?? 'synced',
          conflictRemoteEtag: input.conflictRemoteEtag ?? null,
          conflictRemoteIcs: input.conflictRemoteIcs ?? null,
          updatedAt: now,
        })
        .where(eq(calendarObjects.id, objectId))
        .run();
    } else {
      tx.insert(calendarObjects)
        .values({
          id: objectId,
          calendarId: input.calendarId,
          href: input.href,
          uid: parsed.uid,
          etag: input.etag,
          componentType: parsed.componentType,
          rawIcs: input.rawIcs,
          contentSha256: contentHash,
          syncStatus: input.syncStatus ?? 'synced',
          conflictRemoteEtag: input.conflictRemoteEtag ?? null,
          conflictRemoteIcs: input.conflictRemoteIcs ?? null,
          updatedAt: now,
        })
        .run();
    }

    tx.delete(events).where(eq(events.objectId, objectId)).run();
    tx.delete(todos).where(eq(todos.objectId, objectId)).run();

    if (parsed.componentType === 'VEVENT') {
      for (const ev of parsed.events) {
        tx.insert(events)
          .values({
            id: crypto.randomUUID(),
            objectId,
            calendarId: input.calendarId,
            uid: ev.uid,
            recurrenceId: ev.recurrenceId,
            isMaster: ev.isMaster,
            summary: ev.summary,
            description: ev.description,
            location: ev.location,
            status: ev.status,
            isAllDay: ev.isAllDay,
            timezone: ev.timezone,
            startAtUtc: ev.startAtUtc,
            endAtUtc: ev.endAtUtc,
            dtstartRaw: ev.dtstartRaw,
            dtendRaw: ev.dtendRaw,
            rrule: ev.rrule,
            exdatesJson: JSON.stringify(ev.exdates),
            recurrenceUntilUtc: ev.recurrenceUntilUtc,
            hasRecurrence: ev.hasRecurrence,
            linkedTodoUid: ev.linkedTodoUid,
            updatedAt: now,
          })
          .run();
      }
    } else if (parsed.componentType === 'VTODO' && parsed.todo) {
      const td = parsed.todo;
      tx.insert(todos)
        .values({
          id: crypto.randomUUID(),
          objectId,
          calendarId: input.calendarId,
          uid: td.uid,
          summary: td.summary,
          description: td.description,
          status: td.status,
          priority: td.priority,
          percentComplete: td.percentComplete,
          dueAtUtc: td.dueAtUtc,
          dtstartUtc: td.dtstartUtc,
          completedAtUtc: td.completedAtUtc,
          estimatedMinutes: td.estimatedMinutes,
          categoriesJson: JSON.stringify(td.categories),
          updatedAt: now,
        })
        .run();
    }
  });

  return {
    objectId,
    uid: parsed.uid,
    componentType: parsed.componentType,
    rawIcs: input.rawIcs,
    etag: input.etag,
  };
}

export function markObjectConflict(
  db: Db,
  objectId: string,
  remoteEtag: string | null,
  remoteIcs: string | null,
): void {
  db.update(calendarObjects)
    .set({
      syncStatus: 'conflict',
      conflictRemoteEtag: remoteEtag,
      conflictRemoteIcs: remoteIcs,
      updatedAt: Date.now(),
    })
    .where(eq(calendarObjects.id, objectId))
    .run();
}
