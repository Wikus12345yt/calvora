package io.github.wikus12345yt.calvora

import io.github.wikus12345yt.calvora.data.ApiException
import io.github.wikus12345yt.calvora.data.CalvoraApi
import io.github.wikus12345yt.calvora.data.ConnectRequest
import io.github.wikus12345yt.calvora.data.TokenStore
import io.github.wikus12345yt.calvora.ui.EventDraft
import io.github.wikus12345yt.calvora.ui.RepeatRule
import io.github.wikus12345yt.calvora.ui.Frequency
import io.github.wikus12345yt.calvora.ui.TodoDraft
import io.github.wikus12345yt.calvora.ui.compareVersions
import io.github.wikus12345yt.calvora.ui.eventDraft
import io.github.wikus12345yt.calvora.ui.eventPayload
import io.github.wikus12345yt.calvora.ui.todoDraft
import io.github.wikus12345yt.calvora.ui.todoPayload
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Runs against a disposable development stack only when CALVORA_TEST_URL is set. */
class LiveServerTest {
    private val target = System.getenv("CALVORA_TEST_URL")
    private val tokens = object : TokenStore { override var token: String? = null }
    private val api by lazy { CalvoraApi(target.toHttpUrl(), tokens) }
    private val zone = ZoneId.of("Europe/Warsaw")
    private val name = "android-${UUID.randomUUID()}"

    @Before fun onlyWithServer() = assumeTrue(!target.isNullOrEmpty())

    private suspend fun connect() =
        api.connect(ConnectRequest("http://radicale:5232/", "testuser", "testpass", zone.id))

    private suspend fun found(summary: String) = api.events("2027-02-28T00:00:00Z", "2027-03-10T00:00:00Z", zone.id)
        .filter { it.summary == summary }.sortedBy { it.startUtcMs }

    @Test fun `edits a series without moving it`() = runBlocking {
        connect()
        val calendar = api.calendars().first { it.supportsVevent && !it.readOnly }
        val start = LocalDateTime.parse("2027-03-01T09:00")
        val draft = EventDraft(null, calendar.id, name, start = start, end = start.plusHours(1), description = "Zażółć", reminders = listOf(15),
            repeat = RepeatRule(Frequency.DAILY, 5))
        api.createEvent(eventPayload(draft, zone))
        var series = found(name)
        val starts = series.map { it.startUtcMs }
        try {
            assertEquals(5, series.size)
            assertEquals("Zażółć", series[0].description)

            val renamed = eventDraft(series[2], zone).copy(summary = "$name-all", entireSeries = true)
            api.updateEvent(series[2].uid, eventPayload(renamed, zone))
            series = found("$name-all")
            assertEquals(starts, series.map { it.startUtcMs })
            assertEquals(listOf(15), series[2].reminderMinutes)

            val moved = eventDraft(series[2], zone).let { it.withStart(it.start.plusHours(2)) }
            api.updateEvent(series[2].uid, eventPayload(moved, zone))
            series = found("$name-all")
            assertEquals(starts.mapIndexed { i, ms -> if (i == 2) ms + 7_200_000 else ms }, series.map { it.startUtcMs })

            api.deleteEvent(series[4], entireSeries = false)
            series = found("$name-all")
            assertEquals(4, series.size)
        } finally {
            (found(name) + found("$name-all")).firstOrNull()?.let { api.deleteEvent(it, entireSeries = true) }
        }
        assertTrue(found("$name-all").isEmpty())
        api.logout()
        assertNull(tokens.token)
    }

    @Test fun `keeps a due time and rejects an outdated edit`() = runBlocking {
        connect()
        val calendar = api.calendars().first { it.supportsVtodo && !it.readOnly }
        val draft = TodoDraft(null, calendar.id, name, dueDate = LocalDate.parse("2027-03-02"), dueTime = LocalTime.of(15, 30))
        val created = api.createTodo(todoPayload(draft, zone))
        try {
            val renamed = api.updateTodo(created.uid, todoPayload(todoDraft(created, zone).copy(summary = "$name-2"), zone))
            assertEquals(created.dueAtUtc, renamed.dueAtUtc)
            assertEquals(LocalTime.of(15, 30), todoDraft(renamed, zone).dueTime)
            val allDay = api.updateTodo(renamed.uid, todoPayload(todoDraft(renamed, zone).copy(dueTime = null), zone))
            assertTrue(allDay.dueIsAllDay)
            assertEquals(LocalDate.parse("2027-03-02"), todoDraft(allDay, zone).dueDate)
            try {
                api.updateTodo(created.uid, todoPayload(todoDraft(created, zone).copy(summary = "stale"), zone))
                fail("An outdated ETag must be rejected")
            } catch (e: ApiException) {
                assertTrue("${e.status} ${e.code}", e.isConflict)
            }
            // The server keeps both versions until the user picks one.
            val conflicted = api.todos().single { it.uid == created.uid }
            assertEquals("conflict", conflicted.syncStatus)
            val pair = api.conflicts().single { it.objectId == conflicted.objectId }
            assertEquals("stale", pair.localSummary)
            assertEquals("$name-2", pair.remoteSummary)
            api.resolveConflict(conflicted.objectId, keepLocal = false)
            val restored = api.todos().single { it.uid == created.uid }
            assertEquals("$name-2", restored.summary)
            assertEquals("synced", restored.syncStatus)
        } finally {
            api.todos().filter { it.uid == created.uid }.forEach { api.deleteTodo(it) }
        }
        assertTrue(api.todos().none { it.uid == created.uid })
        api.logout()
    }

    @Test fun `weekly series keeps local time across Warsaw DST`() = runBlocking {
        connect()
        val cal = api.calendars().first { it.supportsVevent && !it.readOnly }
        val start = LocalDateTime.parse("2027-03-22T09:00")
        val draft = EventDraft(null, cal.id, name, start = start, end = start.plusHours(1),
            repeat = RepeatRule(Frequency.WEEKLY, 2))
        suspend fun series() = api.events("2027-03-20T00:00:00Z", "2027-04-07T00:00:00Z", zone.id)
            .filter { it.summary == name }.sortedBy { it.startUtcMs }
        try {
            api.createEvent(eventPayload(draft, zone))
            val expected = listOf("2027-03-22T08:00:00Z", "2027-03-29T07:00:00Z")
            assertEquals(expected, series().map { java.time.Instant.ofEpochMilli(it.startUtcMs).toString() })
        } finally {
            series().firstOrNull()?.let { api.deleteEvent(it, entireSeries = true) }
            api.logout()
        }
    }

    @Test fun `changes a rule, finds the series and compares a real conflict`() = runBlocking {
        connect()
        val calendar = api.calendars().first { it.supportsVevent && !it.readOnly && it.visible }
        val start = LocalDateTime.parse("2027-03-01T09:00")
        val draft = EventDraft(null, calendar.id, name, start = start, end = start.plusHours(1), location = "Sala 1, piętro 2",
            repeat = RepeatRule(Frequency.DAILY, 5))
        try {
            api.createEvent(eventPayload(draft, zone))
            val original = found(name)[1]
            assertEquals(RepeatRule(Frequency.DAILY, 5), eventDraft(original, zone).repeat)
            val weekly = eventDraft(original, zone).copy(entireSeries = true, repeat = RepeatRule(Frequency.WEEKLY, 2))
            api.updateEvent(original.uid, eventPayload(weekly, zone))
            val series = found(name)
            assertEquals(listOf("2027-03-01", "2027-03-08"), series.map { eventDraft(it, zone).start.toLocalDate().toString() })

            val result = api.search(name).results.single()
            assertEquals("VEVENT", result.componentType)
            assertEquals(series[0].startUtcMs, result.atUtcMs)

            // The second edit still uses the first ETag.
            val renamed = eventDraft(series[0], zone).copy(entireSeries = true, location = "Sala 2")
            api.updateEvent(original.uid, eventPayload(renamed, zone))
            try {
                api.updateEvent(original.uid, eventPayload(renamed.copy(location = "Sala 3"), zone))
                fail("An outdated ETag must be rejected")
            } catch (e: ApiException) {
                assertTrue("${e.status} ${e.code}", e.isConflict)
            }
            val conflict = api.conflicts().single { it.objectId == original.objectId }
            val pair = compareVersions(conflict.localIcs, conflict.remoteIcs!!)!!.single()
            assertEquals(listOf("Sala 3", "Sala 2"), listOf(pair.local?.location, pair.remote?.location))
            assertEquals(pair.local?.start, pair.remote?.start)
            assertEquals(emptyList<String>(), pair.otherDifferences)
            api.resolveConflict(conflict.objectId, keepLocal = true)
            assertEquals("Sala 3", found(name)[0].location)
        } finally {
            found(name).firstOrNull()?.let { api.deleteEvent(it, entireSeries = true) }
            api.logout()
        }
    }

    @Test fun `a hidden calendar has no events`() = runBlocking {
        connect()
        val calendar = api.calendars().first { it.supportsVevent && !it.readOnly && it.visible }
        val start = LocalDateTime.parse("2027-03-01T09:00")
        try {
            api.createEvent(eventPayload(EventDraft(null, calendar.id, name, start = start, end = start.plusHours(1)), zone))
            api.setCalendarVisible(calendar.id, false)
            assertTrue(found(name).isEmpty())
            assertEquals(false, api.calendars().single { it.id == calendar.id }.visible)
        } finally {
            api.setCalendarVisible(calendar.id, true)
            found(name).single().let { api.deleteEvent(it, entireSeries = true) }
            api.logout()
        }
    }
}
