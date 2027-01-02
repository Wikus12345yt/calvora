package io.github.wikus12345yt.calvora.ui

import io.github.wikus12345yt.calvora.data.EventOccurrence
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HourlyTest {
    private val warsaw = ZoneId.of("Europe/Warsaw")

    private fun event(id: String, start: String, end: String, allDay: Boolean = false) = EventOccurrence(
        id = id, objectId = id, calendarId = "c", uid = id, syncStatus = "synced", summary = id, isAllDay = allDay,
        start = start, startUtcMs = Instant.parse(start).toEpochMilli(), endUtcMs = Instant.parse(end).toEpochMilli(), isRecurring = false,
    )

    private fun place(day: String, vararg events: EventOccurrence, zone: ZoneId = warsaw): List<String> {
        val date = LocalDate.parse(day)
        return placeEvents(events.toList(), date, HourAxis(listOf(date), zone))
            .map { "${it.event.id} ${it.top}-${it.bottom} ${it.column}/${it.columns}" }
    }

    private fun HourAxis.at(instant: String, day: LocalDate) = position(Instant.parse(instant).toEpochMilli(), day)

    @Test fun `uses the session timezone and clips events to the day`() = assertEquals(
        listOf("trip 0-60 0/1", "late 1380-1440 0/1"),
        place("2027-01-11",
            event("late", "2027-01-11T22:00:00Z", "2027-01-12T05:00:00Z"),
            event("trip", "2027-01-09T00:00:00Z", "2027-01-11T00:00:00Z"),
            event("whole", "2027-01-11T00:00:00Z", "2027-01-12T00:00:00Z", allDay = true)),
    )

    @Test fun `overlapping events share the width but touching events do not`() = assertEquals(
        listOf("a 540-720 0/3", "b 570-630 1/3", "c 600-660 2/3", "d 630-690 1/3", "e 720-780 0/1"),
        place("2027-01-11",
            event("e", "2027-01-11T11:00:00Z", "2027-01-11T12:00:00Z"),
            event("d", "2027-01-11T09:30:00Z", "2027-01-11T10:30:00Z"),
            event("c", "2027-01-11T09:00:00Z", "2027-01-11T10:00:00Z"),
            event("b", "2027-01-11T08:30:00Z", "2027-01-11T09:30:00Z"),
            event("a", "2027-01-11T08:00:00Z", "2027-01-11T11:00:00Z")),
    )

    @Test fun `short events keep a readable height without covering each other`() = assertEquals(
        listOf("a 540-570 0/2", "b 550-580 1/2", "z 1410-1440 0/1"),
        place("2027-01-11",
            event("a", "2027-01-11T08:00:00Z", "2027-01-11T08:05:00Z"),
            event("b", "2027-01-11T08:10:00Z", "2027-01-11T08:10:00Z"),
            event("z", "2027-01-11T22:55:00Z", "2027-01-11T22:59:00Z")),
    )

    @Test fun `spring day has no row to create an event in the missing hour`() {
        val day = LocalDate.parse("2027-03-28")
        val axis = HourAxis(List(7) { day.minusDays(6L - it) }, warsaw)
        assertEquals(1440, axis.length)
        assertEquals(listOf(2), axis.rows.filter { axis.start(it, day) == null }.map { it.time.hour })
        assertTrue(axis.rows.all { axis.start(it, day.minusDays(1)) != null })
        assertEquals(listOf("x 90-210 0/1"), place("2027-03-28", event("x", "2027-03-28T00:30:00Z", "2027-03-28T01:30:00Z")))
    }

    @Test fun `autumn week repeats one hour only on the day of the change`() {
        val day = LocalDate.parse("2027-10-31")
        val axis = HourAxis(List(7) { day.minusDays(6L - it) }, warsaw)
        assertEquals(1500, axis.length)
        assertEquals(listOf(1, 2, 2, 3), axis.rows.map { it.time.hour }.slice(1..4))
        assertEquals(listOf("2027-10-31T00:00:00Z", "2027-10-31T01:00:00Z"),
            axis.rows.slice(2..3).map { axis.start(it, day)!!.toInstant().toString() })
        assertNull(axis.start(axis.rows[3], day.minusDays(1)))
        assertEquals(150, axis.at("2027-10-31T00:30:00Z", day))
        assertEquals(210, axis.at("2027-10-31T01:30:00Z", day))
        assertEquals(240, axis.at("2027-10-31T02:00:00Z", day))
        // 03:00 is in the same row on a day without a clock change.
        assertEquals(240, axis.at("2027-10-30T01:00:00Z", day.minusDays(1)))
        assertEquals(1500, axis.at("2027-10-31T23:00:00Z", day))
    }

    @Test fun `handles half-hour and midnight clock changes`() {
        val howe = ZoneId.of("Australia/Lord_Howe")
        val autumn = LocalDate.parse("2027-04-04")
        assertEquals(1470, HourAxis(listOf(autumn), howe).length)
        // Clocks go back from 24:00 to 23:00, so the repeated hour belongs to the day that ends.
        val asuncion = ZoneId.of("America/Asuncion")
        val day = LocalDate.parse("2023-03-25")
        val axis = HourAxis(listOf(day), asuncion)
        assertEquals(1500, axis.length)
        assertEquals(1470, axis.at("2023-03-26T03:30:00Z", day))
        assertEquals(1440, HourAxis(listOf(day.plusDays(1)), asuncion).length)
    }
}
