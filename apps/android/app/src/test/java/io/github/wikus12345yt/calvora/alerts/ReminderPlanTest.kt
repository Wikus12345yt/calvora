package io.github.wikus12345yt.calvora.alerts

import io.github.wikus12345yt.calvora.data.EventOccurrence
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class ReminderPlanTest {
    private val zone = ZoneId.of("Europe/Warsaw")
    private val midnight = "2027-03-29T00:00:00Z"
    private val date = Instant.parse(midnight).toEpochMilli()
    private val event = EventOccurrence(
        id = "event", objectId = "object", calendarId = "calendar", uid = "secret-uid",
        syncStatus = "synced", summary = "Private title", isAllDay = false, start = midnight,
        startUtcMs = date, endUtcMs = date + 3_600_000, isRecurring = true,
        recurrenceId = "2027-03-28T00:00:00Z", reminderMinutes = listOf(0, 0),
    )

    @Test fun allDayUsesLocalMidnightAfterDst() {
        val plan = reminderPlan(listOf(event.copy(isAllDay = true)), zone, date - 86_400_000, Long.MAX_VALUE)
        assertEquals(Instant.parse("2027-03-28T22:00:00Z").toEpochMilli(), plan.single().alarmTime())
    }

    @Test fun movedOccurrenceReplacesOriginalAndIsDeduplicated() {
        val moved = event.copy(startUtcMs = date + 60_000)
        val plan = reminderPlan(listOf(moved, moved), zone, date, Long.MAX_VALUE)
        assertTrue(dueReminders(plan, emptySet(), date).isEmpty())
        assertEquals(plan, dueReminders(plan, emptySet(), date + 60_000))
        assertTrue(dueReminders(plan, plan, date + 60_000).isEmpty())
        assertFalse(plan.single().contains("secret-uid"))
        assertFalse(plan.single().contains(event.summary))
    }

    @Test fun filtersCancelledPendingExpiredAndStale() {
        val events = listOf(event.copy(status = "CANCELLED"), event.copy(syncStatus = "pending_delete"))
        assertTrue(reminderPlan(events, zone, date, Long.MAX_VALUE).isEmpty())
        assertTrue(reminderPlan(listOf(event), zone, date - 1, date).isEmpty())
        val plan = reminderPlan(listOf(event), zone, date, Long.MAX_VALUE)
        assertTrue(dueReminders(plan, emptySet(), date + GRACE_MS).isEmpty())
    }

    @Test fun differentOccurrencesAtSameTimeRemainDistinct() {
        val second = event.copy(recurrenceId = midnight)
        assertEquals(2, reminderPlan(listOf(event, second), zone, date, Long.MAX_VALUE).size)
    }
}
