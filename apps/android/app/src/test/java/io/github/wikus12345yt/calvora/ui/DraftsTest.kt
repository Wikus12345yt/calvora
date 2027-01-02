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

    @Test fun `reads only rules that the editor can represent`() {
        assertEquals(RepeatRule(Frequency.WEEKLY, null), RepeatRule.parse("FREQ=WEEKLY"))
        assertEquals(RepeatRule(Frequency.BIWEEKLY, 7), RepeatRule.parse("FREQ=WEEKLY;COUNT=7;INTERVAL=2"))
        assertEquals(RepeatRule(Frequency.DAILY, null), RepeatRule.parse("FREQ=DAILY;INTERVAL=1;WKST=SU"))
        for (rule in Frequency.entries.map { RepeatRule(it, 9) }) assertEquals(rule, RepeatRule.parse(rule.ical()))
        for (bad in listOf("", "FREQ=BIWEEKLY", "FREQ=HOURLY", "FREQ=MONTHLY;INTERVAL=2", "FREQ=WEEKLY;BYDAY=MO",
            "FREQ=DAILY;UNTIL=20270301", "FREQ=DAILY;COUNT=1", "FREQ=DAILY;COUNT=x", "FREQ=DAILY;FREQ=WEEKLY")) {
            assertEquals(bad, null, RepeatRule.parse(bad))
        }
    }

    @Test fun `sends an edited rule only for the whole series and never replaces an unsupported one`() {
        fun series(rule: String?) =
            eventDraft(event("2027-03-01T10:00:00Z", "2027-03-01T11:00:00Z", recurring = true).copy(rrule = rule), warsaw)
        val simple = series("FREQ=DAILY;COUNT=5")
        assertEquals(RepeatRule(Frequency.DAILY, 5), simple.repeat)
        assertFalse(eventPayload(simple.copy(summary = "x", entireSeries = true), warsaw).containsKey("rrule"))
        val edited = simple.copy(repeat = RepeatRule(Frequency.WEEKLY, 5))
        assertFalse(eventPayload(edited, warsaw).containsKey("rrule"))
        val payload = eventPayload(edited.copy(entireSeries = true), warsaw)
        assertEquals("\"FREQ=WEEKLY;COUNT=5\"", payload["rrule"].toString())
        assertFalse(payload.containsKey("start"))
        assertEquals("null", eventPayload(simple.copy(entireSeries = true, repeat = null), warsaw)["rrule"].toString())
        for (rule in listOf("FREQ=MONTHLY;BYDAY=-1FR", null)) {
            val kept = series(rule).copy(entireSeries = true, summary = "x")
            assertFalse(kept.canRepeat)
            assertFalse(eventPayload(kept, warsaw).containsKey("rrule"))
        }
    }

    @Test fun `duplicates an occurrence as one new event at the same instant`() {
        // The second 02:30 of the autumn night.
        val original = event("2027-10-31T01:30:00Z", "2027-10-31T02:30:00Z", recurring = true)
            .copy(rrule = "FREQ=DAILY", location = "Room", reminderMinutes = listOf(17))
        val copy = duplicate(eventDraft(original, warsaw).copy(summary = "Edited"), original)
        assertTrue(copy.isNew)
        check(
            """{"calendarId":"c","summary":"Edited","location":"Room","reminderMinutes":[17],"isAllDay":false,
            "timezone":"Europe/Warsaw","start":"2027-10-31T01:30:00Z","end":"2027-10-31T02:30:00Z"}""",
            eventPayload(copy, warsaw),
        )
        // Only the end is in the repeated hour.
        val late = event("2027-10-30T23:30:00Z", "2027-10-31T01:30:00Z")
        assertTrue("\"end\":\"2027-10-31T01:30:00Z\"" in eventPayload(duplicate(eventDraft(late, warsaw), late), warsaw).toString())
    }

    @Test fun `rebase keeps edits and takes other fields from the newer version`() {
        val old = event("2027-01-13T09:00:00Z", "2027-01-13T10:00:00Z").copy(location = "Old room")
        val new = old.copy(etag = "e2", location = "New room", summary = "Theirs")
        val editor = EditorState(eventDraft(old, warsaw), eventDraft(old, warsaw).copy(summary = "Mine"))
        check("""{"calendarId":"c","etag":"e2","scope":"all","recurrenceId":null,"summary":"Mine"}""",
            eventPayload(rebase(editor, listOf(new), emptyList(), warsaw).draft as EventDraft, warsaw))
        assertEquals(editor, rebase(editor, listOf(new.copy(syncStatus = "conflict")), emptyList(), warsaw))
        assertEquals(editor, rebase(editor, emptyList(), emptyList(), warsaw))
        val task = todo("2027-01-13T14:30:00Z", false)
        val edited = todoDraft(task, warsaw).let { EditorState(it, it.copy(dueTime = null)) }
        check("""{"calendarId":"c","etag":"e2","due":"2027-01-13T00:00:00Z","dueIsAllDay":true}""",
            todoPayload(rebase(edited, emptyList(), listOf(task.copy(etag = "e2", summary = "Theirs")), warsaw).draft as TodoDraft, warsaw))
    }
}
