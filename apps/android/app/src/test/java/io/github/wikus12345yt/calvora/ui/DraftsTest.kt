package io.github.wikus12345yt.calvora.ui

import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftsTest {
    private val warsaw = ZoneId.of("Europe/Warsaw")

    private fun event(start: String, end: String, allDay: Boolean = false, recurring: Boolean = false) = EventOccurrence(
        id = "i", objectId = "o", calendarId = "c", uid = "u", etag = "e", syncStatus = "synced", summary = "Old",
        isAllDay = allDay, start = start, startUtcMs = Instant.parse(start).toEpochMilli(),
        endUtcMs = Instant.parse(end).toEpochMilli(), isRecurring = recurring,
    )

    private fun todo(due: String, allDay: Boolean) = Todo(
        id = "i", objectId = "o", calendarId = "c", uid = "u", etag = "e", syncStatus = "synced", summary = "Old",
        status = "NEEDS-ACTION", dueAtUtc = Instant.parse(due).toEpochMilli(), dueIsAllDay = allDay, estimatedMinutes = 30,
    )

    private fun check(expected: String, actual: Any) =
        assertEquals(Json.parseToJsonElement(expected), Json.parseToJsonElement(actual.toString()))

    @Test fun `renaming a series from a later occurrence sends no dates`() {
        val draft = eventDraft(event("2027-01-13T09:00:30Z", "2027-01-13T10:00:00Z", recurring = true), warsaw)
        check(
            """{"calendarId":"c","etag":"e","scope":"all","recurrenceId":"2027-01-13T09:00:30Z","summary":"New"}""",
            eventPayload(draft.copy(summary = " New ", entireSeries = true), warsaw),
        )
    }

    @Test fun `edits one occurrence by default`() {
        val draft = eventDraft(event("2027-01-13T09:00:00Z", "2027-01-13T10:00:00Z", recurring = true), warsaw)
        check(
            """{"calendarId":"c","etag":"e","scope":"this","recurrenceId":"2027-01-13T09:00:00Z","isAllDay":false,
            "timezone":"Europe/Warsaw","start":"2027-01-13T11:00:00Z","end":"2027-01-13T12:00:00Z"}""",
            eventPayload(draft.withStart(draft.start.plusHours(2)), warsaw),
        )
    }

    @Test fun `all-day events use an inclusive last day and UTC dates`() {
        val draft = eventDraft(event("2027-01-13T00:00:00Z", "2027-01-15T00:00:00Z", allDay = true), warsaw)
        assertEquals(LocalDate.parse("2027-01-14"), draft.end.toLocalDate())
        assertFalse(timesChanged(draft, warsaw))
        val payload = eventPayload(draft.copy(end = draft.end.plusDays(1)), warsaw).toString()
        assertTrue(payload, "\"start\":\"2027-01-13T00:00:00Z\",\"end\":\"2027-01-16T00:00:00Z\"" in payload)
    }

    @Test fun `keeps an untouched start in the repeated autumn hour`() {
        // 02:30 happens twice on this day; this event starts at the second one.
        val draft = eventDraft(event("2027-10-31T01:30:00Z", "2027-10-31T03:00:00Z"), warsaw)
        val payload = eventPayload(draft.copy(end = draft.end.plusHours(1)), warsaw).toString()
        assertTrue(payload, "\"start\":\"2027-10-31T01:30:00Z\",\"end\":\"2027-10-31T04:00:00Z\"" in payload)
    }

    @Test fun `switching an all-day event to timed gives a valid range`() {
        val day = LocalDateTime.parse("2027-01-13T00:00")
        val draft = EventDraft(null, "c", "x", allDay = true, start = day, end = day).withAllDay(false)
        assertTrue(draft.validTimes)
        assertFalse(draft.copy(end = draft.start).validTimes)
    }

    @Test fun `renaming a task keeps its due time out of the request`() = check(
        """{"calendarId":"c","etag":"e","summary":"New"}""",
        todoPayload(todoDraft(todo("2027-01-13T14:30:00Z", false), warsaw).copy(summary = "New"), warsaw),
    )

    @Test fun `changes and clears a due date`() {
        val timed = todoDraft(todo("2027-01-13T14:30:00Z", false), warsaw)
        check(
            """{"calendarId":"c","etag":"e","due":"2027-07-13T13:30:00Z","dueIsAllDay":false}""",
            todoPayload(timed.copy(dueDate = LocalDate.parse("2027-07-13")), warsaw),
        )
        check(
            """{"calendarId":"c","etag":"e","due":"2027-01-13T00:00:00Z","dueIsAllDay":true}""",
            todoPayload(timed.copy(dueTime = null), warsaw),
        )
        check(
            """{"calendarId":"c","etag":"e","due":null}""",
            todoPayload(timed.copy(dueDate = null, dueTime = null), warsaw),
        )
    }

    @Test fun `preserve custom reminders unless modified and allow clearing`() {
        val original = event("2027-01-02T09:00:00Z", "2027-01-02T10:00:00Z").copy(reminderMinutes = listOf(17))
        val draft = eventDraft(original, warsaw)
        assertEquals(listOf(17), draft.reminders)
        assertFalse(eventPayload(draft.copy(summary = "Edit"), warsaw).containsKey("reminderMinutes"))
        assertEquals("[]", eventPayload(draft.copy(reminders = emptyList()), warsaw)["reminderMinutes"].toString())
        assertEquals("[17,0]", eventPayload(draft.copy(reminders = listOf(17, 0)), warsaw)["reminderMinutes"].toString())
    }

    @Test fun `month respects week start leap days and six row months`() {
        val leap = monthCells(LocalDate.of(2028, 2, 1), java.time.DayOfWeek.MONDAY)
        assertEquals(29, leap.filterNotNull().size)
        assertEquals(1, leap[1]?.dayOfMonth)
        val six = monthCells(LocalDate.of(2026, 8, 17), java.time.DayOfWeek.SUNDAY)
        assertEquals(42, six.size)
        assertEquals(31, six[36]?.dayOfMonth)
    }

    @Test fun `calendar preview skips invalid dates instead of drifting`() {
        assertEquals(listOf("2028-02-29", "2032-02-29", "2036-02-29"),
            RepeatRule(Frequency.YEARLY).preview(LocalDate.parse("2028-02-29")).map { it.toString() })
        assertEquals(listOf("2027-01-31", "2027-03-31"),
            RepeatRule(Frequency.MONTHLY, 2).preview(LocalDate.parse("2027-01-31")).map { it.toString() })
    }

    @Test fun `only new events send recurrence rules`() {
        val old = eventDraft(event("2027-03-01T10:00:00Z", "2027-03-01T11:00:00Z", recurring = true), warsaw)
        val rule = RepeatRule(Frequency.BIWEEKLY, null)
        assertFalse(eventPayload(old.copy(repeat = rule), warsaw).containsKey("rrule"))
        assertFalse(eventPayload(old.copy(original = null), warsaw).containsKey("rrule"))
        val payload = eventPayload(old.copy(original = null, allDay = true, repeat = rule), warsaw)
        assertEquals(Json.parseToJsonElement("\"FREQ=WEEKLY;INTERVAL=2\""), payload["rrule"])
    }
}
