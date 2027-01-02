package io.github.wikus12345yt.calvora.ui

import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

sealed interface Draft {
    val calendarId: String
    val summary: String
    val isNew: Boolean
}

/** For all-day events only the dates count, and the end date is the last day of the event. */
data class EventDraft(
    val original: EventOccurrence?,
    override val calendarId: String,
    override val summary: String = "",
    val allDay: Boolean = false,
    val start: LocalDateTime,
    val end: LocalDateTime,
    val location: String = "",
    val description: String = "",
    val entireSeries: Boolean = false,
    val reminders: List<Int> = original?.reminderMinutes.orEmpty(),
    val repeat: RepeatRule? = null,
) : Draft {
    override val isNew get() = original == null
    val validTimes get() = if (allDay) end.toLocalDate() >= start.toLocalDate() else end > start

    /** Moves the end along, so the event keeps its length. */
    fun withStart(value: LocalDateTime) = copy(start = value, end = end.plus(java.time.Duration.between(start, value)))

    fun withAllDay(value: Boolean): EventDraft {
        if (value || end > start) return copy(allDay = value)
        val morning = start.toLocalDate().atTime(9, 0)
        return copy(allDay = false, start = morning, end = end.toLocalDate().atTime(10, 0))
    }
}

data class TodoDraft(
    val original: Todo?,
    override val calendarId: String,
    override val summary: String = "",
    val description: String = "",
    val dueDate: LocalDate? = null,
    /** Null means that the task is due on the whole day. */
    val dueTime: LocalTime? = null,
) : Draft {
    override val isNew get() = original == null
}

fun eventDraft(event: EventOccurrence, zone: ZoneId): EventDraft {
    val eventZone = if (event.isAllDay) ZoneOffset.UTC else zone
    val endMs = if (event.isAllDay) maxOf(event.startUtcMs, event.endUtcMs - 1) else event.endUtcMs
    return EventDraft(
        event, event.calendarId, event.summary, event.isAllDay,
        start = localTime(event.startUtcMs, eventZone),
        end = localTime(endMs, eventZone).let { if (event.isAllDay) it.toLocalDate().atStartOfDay() else it },
        location = event.location.orEmpty(), description = event.description.orEmpty(),
    )
}

fun todoDraft(todo: Todo, zone: ZoneId): TodoDraft {
    val due = todo.dueAtUtc?.let { localTime(it, if (todo.dueIsAllDay) ZoneOffset.UTC else zone) }
    return TodoDraft(
        todo, todo.calendarId, todo.summary, todo.description.orEmpty(),
        due?.toLocalDate(), due?.toLocalTime().takeUnless { todo.dueIsAllDay },
    )
}

fun timesChanged(draft: EventDraft, zone: ZoneId): Boolean {
    val before = eventDraft(draft.original ?: return true, zone)
    return draft.allDay != before.allDay || draft.start != before.start || draft.end != before.end
}

/** Sends only edited fields: an untouched occurrence date would otherwise move the whole series. */
fun eventPayload(draft: EventDraft, zone: ZoneId): JsonObject = buildJsonObject {
    val event = draft.original
    if (event == null) draft.repeat?.let { put("rrule", it.ical()) }
    val before = event?.let { eventDraft(it, zone) }
    put("calendarId", draft.calendarId)
    if (event != null) {
        put("etag", event.etag)
        put("scope", if (draft.entireSeries || !event.isRecurring) "all" else "this")
        put("recurrenceId", if (event.isRecurring) event.recurrenceId ?: event.start else null)
    }
    if (draft.summary != before?.summary) put("summary", draft.summary.trim())
    if (draft.location != before?.location.orEmpty()) put("location", draft.location.trim().ifEmpty { null })
    if (draft.description != before?.description.orEmpty()) put("description", draft.description.trim().ifEmpty { null })
    if (draft.reminders != before?.reminders.orEmpty()) {
        putJsonArray("reminderMinutes") { draft.reminders.forEach { add(it) } }
    }
    if (timesChanged(draft, zone)) {
        put("isAllDay", draft.allDay)
        put("timezone", zone.id)
        if (draft.allDay) {
            put("start", draft.start.toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toString())
            put("end", draft.end.toLocalDate().plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant().toString())
        } else {
            // Reuse untouched instants, because a local time is ambiguous when clocks go back.
            val timed = before?.takeIf { !it.allDay }
            put("start", instant(draft.start, zone, timed?.start, event?.startUtcMs).toString())
            put("end", instant(draft.end, zone, timed?.end, event?.endUtcMs).toString())
        }
    }
}

fun todoPayload(draft: TodoDraft, zone: ZoneId): JsonObject = buildJsonObject {
    val todo = draft.original
    val before = todo?.let { todoDraft(it, zone) }
    put("calendarId", draft.calendarId)
    if (todo != null) put("etag", todo.etag)
    if (draft.summary != before?.summary) put("summary", draft.summary.trim())
    if (draft.description != before?.description.orEmpty()) put("description", draft.description.trim().ifEmpty { null })
    if (draft.dueDate != before?.dueDate || draft.dueTime != before?.dueTime) {
        val time = draft.dueTime
        when {
            draft.dueDate == null -> put("due", null as String?)
            time == null -> {
                put("due", draft.dueDate.atStartOfDay(ZoneOffset.UTC).toInstant().toString())
                put("dueIsAllDay", true)
            }
            else -> {
                put("due", draft.dueDate.atTime(time).atZone(zone).toInstant().toString())
                put("dueIsAllDay", false)
            }
        }
    }
}

private fun localTime(utcMs: Long, zone: ZoneId): LocalDateTime =
    LocalDateTime.ofInstant(Instant.ofEpochMilli(utcMs), zone)

private fun instant(value: LocalDateTime, zone: ZoneId, before: LocalDateTime?, beforeMs: Long?): Instant =
    if (value == before && beforeMs != null) Instant.ofEpochMilli(beforeMs) else value.atZone(zone).toInstant()
