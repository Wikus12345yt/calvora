package io.github.wikus12345yt.calvora.ui

import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

const val AGENDA_DAYS = 60L

data class AgendaDay(val date: LocalDate, val events: List<EventOccurrence>)

private fun dateAt(utcMs: Long, zone: ZoneId): LocalDate = Instant.ofEpochMilli(utcMs).atZone(zone).toLocalDate()

/** Lists every day with events, repeating events that span several days. */
fun agendaDays(events: List<EventOccurrence>, zone: ZoneId, from: LocalDate, length: Long = AGENDA_DAYS): List<AgendaDay> {
    val until = from.plusDays(length)
    val days = sortedMapOf<LocalDate, MutableList<EventOccurrence>>()
    for (event in events) {
        // All-day events are stored as UTC midnights and must not shift with the timezone.
        val eventZone = if (event.isAllDay) ZoneOffset.UTC else zone
        val last = dateAt(maxOf(event.startUtcMs, event.endUtcMs - 1), eventZone)
        var day = maxOf(dateAt(event.startUtcMs, eventZone), from)
        while (day <= last && day < until) {
            days.getOrPut(day) { mutableListOf() } += event
            day = day.plusDays(1)
        }
    }
    return days.map { (date, list) ->
        AgendaDay(date, list.sortedWith(compareBy({ !it.isAllDay }, { it.startUtcMs }, { it.summary })))
    }
}

fun dueDate(todo: Todo, zone: ZoneId): LocalDate? =
    todo.dueAtUtc?.let { dateAt(it, if (todo.dueIsAllDay) ZoneOffset.UTC else zone) }

fun isOverdue(todo: Todo, zone: ZoneId, now: Instant): Boolean {
    val due = todo.dueAtUtc ?: return false
    if (todo.status == "COMPLETED" || todo.status == "CANCELLED") return false
    return if (todo.dueIsAllDay) dueDate(todo, zone)!! < now.atZone(zone).toLocalDate() else due < now.toEpochMilli()
}
