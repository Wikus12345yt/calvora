package io.github.wikus12345yt.calvora.ui

import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AgendaTest {
    private val newYork = ZoneId.of("America/New_York")
    private val from = LocalDate.parse("2027-01-10")

    private fun event(id: String, start: String, end: String, allDay: Boolean = false) = EventOccurrence(
        id = id, objectId = id, calendarId = "c", uid = id, syncStatus = "synced", summary = id, isAllDay = allDay,
        start = start, startUtcMs = Instant.parse(start).toEpochMilli(), endUtcMs = Instant.parse(end).toEpochMilli(), isRecurring = false,
    )

    private fun todo(due: String, allDay: Boolean, status: String = "NEEDS-ACTION") = Todo(
        id = "t", objectId = "t", calendarId = "c", uid = "t", syncStatus = "synced", summary = "t", status = status,
        dueAtUtc = Instant.parse(due).toEpochMilli(), dueIsAllDay = allDay, estimatedMinutes = 30,
    )

    private fun days(vararg events: EventOccurrence) =
        agendaDays(events.toList(), newYork, from).map { day -> day.date.toString() to day.events.map { it.id } }

    @Test fun `keeps all-day dates and lists them before timed events`() = assertEquals(
        listOf("2027-01-11" to listOf("all", "late")),
        days(
            event("late", "2027-01-12T01:00:00Z", "2027-01-12T02:00:00Z"),
            event("all", "2027-01-11T00:00:00Z", "2027-01-12T00:00:00Z", allDay = true),
        ),
    )

    @Test fun `repeats multi-day events and drops days outside the range`() = assertEquals(
        listOf("2027-01-10" to listOf("trip"), "2027-01-11" to listOf("trip")),
        days(
            event("trip", "2027-01-09T15:00:00Z", "2027-01-12T05:00:00Z"),
            event("past", "2027-01-09T00:00:00Z", "2027-01-10T00:00:00Z", allDay = true),
            event("far", "2027-06-01T00:00:00Z", "2027-06-02T00:00:00Z", allDay = true),
        ),
    )

    @Test fun `an all-day task is overdue only after its date ends locally`() {
        val task = todo("2027-01-11T00:00:00Z", allDay = true)
        assertEquals(LocalDate.parse("2027-01-11"), dueDate(task, newYork))
        assertFalse(isOverdue(task, newYork, Instant.parse("2027-01-12T04:59:00Z")))
        assertTrue(isOverdue(task, newYork, Instant.parse("2027-01-12T05:00:00Z")))
    }

    @Test fun `a timed task is overdue after its time unless completed`() {
        val now = Instant.parse("2027-01-11T12:00:01Z")
        assertTrue(isOverdue(todo("2027-01-11T12:00:00Z", allDay = false), newYork, now))
        assertFalse(isOverdue(todo("2027-01-11T12:00:00Z", allDay = false, status = "COMPLETED"), newYork, now))
    }
}
