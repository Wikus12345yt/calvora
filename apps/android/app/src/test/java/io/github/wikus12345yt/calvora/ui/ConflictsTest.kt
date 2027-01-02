package io.github.wikus12345yt.calvora.ui

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConflictsTest {
    private fun calendar(vararg blocks: String) =
        "BEGIN:VCALENDAR\nVERSION:2.0\n${blocks.joinToString("\n")}\nEND:VCALENDAR\n".replace("\n", "\r\n")

    private fun event(vararg lines: String, type: String = "VEVENT") = "BEGIN:$type\n${lines.joinToString("\n")}\nEND:$type"

    private fun main(ics: String) = parseIcs(ics)!!.getValue(null)
    private fun timed(text: String) = IcsTime(Instant.parse(text).toEpochMilli(), false)
    private fun date(text: String) = IcsTime(Instant.parse("${text}T00:00:00Z").toEpochMilli(), true)

    private val start = "DTSTART;TZID=Europe/Warsaw:20270715T090000"

    @Test fun `unfolds, unescapes and ignores nested components`() {
        val item = main(calendar(
            "BEGIN:VTIMEZONE\nTZID:Europe/Warsaw\nBEGIN:STANDARD\nDTSTART:19701025T030000\nEND:STANDARD\nEND:VTIMEZONE",
            event("UID:u", "SUMMARY;LANGUAGE=pl;X-A=\"a:b;c\":Za\n żółć\\, test", "DESCRIPTION:One\\nTwo\\\\n\\;", start,
                "DTEND:20270715T080000Z", "BEGIN:VALARM\nDESCRIPTION:Alarm\nTRIGGER:-PT5M\nEND:VALARM"),
        ))
        assertEquals("Zażółć, test", item.title)
        assertEquals("One\nTwo\\n;", item.description)
        assertEquals("", item.location)
        assertEquals(timed("2027-07-15T07:00:00Z"), item.start)
        assertEquals(timed("2027-07-15T08:00:00Z"), item.end)
        assertEquals(listOf("DESCRIPTION:Alarm", "TRIGGER:-PT5M"), item.other["VALARM"])
    }

    @Test fun `derives the end from a duration or a date`() {
        assertEquals(timed("2027-07-15T08:30:00Z"), main(calendar(event(start, "DURATION:PT1H30M"))).end)
        // One nominal day over the spring change lasts 23 hours.
        assertEquals(timed("2027-03-28T10:00:00Z"),
            main(calendar(event("DTSTART;TZID=Europe/Warsaw:20270327T120000", "DURATION:P1D"))).end)
        assertEquals(date("2027-01-02"), main(calendar(event("DTSTART;VALUE=DATE:20270101"))).end)
        assertEquals(date("2027-01-03"), main(calendar(event("DUE;VALUE=DATE:20270103", "SUMMARY:x", type = "VTODO"))).end)
    }

    @Test fun `anything uncertain falls back to raw data`() {
        for (bad in listOf(
            "", "ics1", calendar(), "BEGIN:VCALENDAR\nBEGIN:VEVENT\n$start",
            calendar(event("SUMMARY:No start")),
            calendar(event("DTSTART:20270715T090000")),
            calendar(event("DTSTART;TZID=Custom zone:20270715T090000")),
            calendar(event("DTSTART:20271315T090000Z")),
            calendar(event(start, "SUMMARY:a", "SUMMARY:b")),
            calendar(event(start, "DURATION:soon")),
            calendar(event(start, "DURATION:P999999999999999999W")),
            calendar(event(start, "SUMMARY;ENCODING=QUOTED-PRINTABLE:a=20b")),
            calendar(event(start), event(start)),
            calendar(event(start, "RECURRENCE-ID:20270715T070000Z")),
        )) assertNull(bad, parseIcs(bad))
        assertNull(compareVersions(calendar(event(start)), "broken"))
    }

    @Test fun `compares content, not notation`() {
        val local = calendar(event("UID:u", "SEQUENCE:1", start, "DURATION:PT1H", "SUMMARY:A", "RRULE:FREQ=DAILY"))
        val same = calendar(event("UID:u", "SEQUENCE:2", "DTSTART:20270715T070000Z", "DTEND:20270715T080000Z", "SUMMARY:A", "RRULE:FREQ=DAILY"))
        val pair = compareVersions(local, same)!!.single()
        assertEquals(pair.local, pair.remote)
        val changed = compareVersions(local, same.replace("DAILY", "WEEKLY"))!!.single()
        assertEquals(listOf("RRULE"), changed.otherDifferences)
    }

    @Test fun `shows only a separately changed occurrence of a series`() {
        val series = event(start, "SUMMARY:Series", "RRULE:FREQ=DAILY")
        val moved = event("RECURRENCE-ID;TZID=Europe/Warsaw:20270716T090000", "DTSTART;TZID=Europe/Warsaw:20270716T110000", "SUMMARY:Moved")
        val pair = compareVersions(calendar(series, moved), calendar(series))!!.single()
        assertEquals(timed("2027-07-16T07:00:00Z"), pair.occurrence)
        assertEquals("Moved", pair.local?.title)
        assertNull(pair.remote)
        assertNotNull(parseIcs(calendar(moved, series)))
        assertTrue(pair.otherDifferences.isEmpty())
    }
}
