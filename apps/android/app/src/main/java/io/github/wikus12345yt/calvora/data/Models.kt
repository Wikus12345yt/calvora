package io.github.wikus12345yt.calvora.data

import kotlinx.serialization.Serializable

@Serializable
data class Session(val id: String, val userTimezone: String, val defaultView: String, val expiresAt: Long)

@Serializable
data class Account(
    val id: String,
    val serverUrl: String,
    val username: String,
    val lastSyncAt: Long? = null,
    val lastSyncStatus: String,
    val lastSyncError: String? = null,
)

@Serializable
data class SessionInfo(val session: Session, val account: Account)

@Serializable
data class CalendarInfo(
    val id: String,
    val displayName: String,
    val color: String,
    val supportsVevent: Boolean,
    val supportsVtodo: Boolean,
    val readOnly: Boolean,
    val visible: Boolean,
)

@Serializable
data class EventOccurrence(
    val id: String,
    val objectId: String,
    val calendarId: String,
    val uid: String,
    val etag: String? = null,
    val syncStatus: String,
    val summary: String,
    val description: String? = null,
    val location: String? = null,
    val isAllDay: Boolean,
    val start: String,
    val startUtcMs: Long,
    val endUtcMs: Long,
    val isRecurring: Boolean,
    val recurrenceId: String? = null,
    val reminderMinutes: List<Int> = emptyList(),
    val status: String? = null,
    /** The rule of the whole series. Null for a series made only of extra dates or changed occurrences. */
    val rrule: String? = null,
)

@Serializable
data class Todo(
    val id: String,
    val objectId: String,
    val calendarId: String,
    val uid: String,
    val etag: String? = null,
    val syncStatus: String,
    val summary: String,
    val description: String? = null,
    val status: String,
    val dueAtUtc: Long? = null,
    /** Servers up to v0.2.0 do not send this field. */
    val dueIsAllDay: Boolean = false,
    val estimatedMinutes: Int,
)

@Serializable
data class ConnectRequest(val serverUrl: String, val username: String, val password: String, val timezone: String)

@Serializable
data class SearchResult(
    val id: String,
    val objectId: String,
    val calendarId: String,
    val calendarName: String,
    val componentType: String,
    val summary: String,
    /** For a series this is its first date. */
    val atUtcMs: Long? = null,
    val isAllDay: Boolean,
)

@Serializable
data class SearchResponse(val results: List<SearchResult>, val hasMore: Boolean)

@Serializable
internal data class CalendarList(val calendars: List<CalendarInfo>)

@Serializable
internal data class EventList(val occurrences: List<EventOccurrence>)

@Serializable
internal data class TodoList(val todos: List<Todo>)

@Serializable
internal data class TodoResult(val todo: Todo)

@Serializable
internal data class ErrorBody(val error: ErrorDetail)

@Serializable
internal data class ErrorDetail(val code: String, val message: String)

@Serializable
data class Conflict(
    val objectId: String,
    val calendarId: String,
    val localSummary: String?,
    val remoteSummary: String?,
    val localIcs: String,
    val remoteIcs: String?,
    val remoteEtag: String?,
)

@Serializable
internal data class ConflictList(val conflicts: List<Conflict>)
