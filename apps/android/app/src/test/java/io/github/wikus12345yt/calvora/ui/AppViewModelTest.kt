package io.github.wikus12345yt.calvora.ui

import android.os.Looper
import androidx.work.testing.WorkManagerTestInitHelper
import io.github.wikus12345yt.calvora.data.CalvoraApi
import io.github.wikus12345yt.calvora.data.TokenStore
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.ConcurrentLinkedQueue
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Runs the view model against a small fake server that keeps one event, one task and two calendars. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppViewModelTest {
    private val zone = ZoneId.of("Europe/Warsaw")
    private val today = LocalDate.now(zone)
    private val server = MockWebServer()
    private val requests = ConcurrentLinkedQueue<String>()
    private val app = RuntimeEnvironment.getApplication()
    private val model = AppViewModel(app)

    private var account = "a"
    private var hidden = false
    private var conflict = false
    private var etag = "e1"
    private var location = "Old room"

    private fun calendar(id: String, visible: Boolean) = """{"id":"$id","displayName":"$id","color":"#16a34a",
        "supportsVevent":true,"supportsVtodo":true,"readOnly":false,"visible":$visible}"""

    private fun event(): String {
        val start = today.plusDays(1).atTime(9, 0).atZone(zone).toInstant()
        return """{"id":"o","objectId":"o","calendarId":"c","uid":"u","etag":"$etag","syncStatus":"${if (conflict) "conflict" else "synced"}",
            "summary":"Old","location":"$location","isAllDay":false,"start":"$start","startUtcMs":${start.toEpochMilli()},
            "endUtcMs":${start.toEpochMilli() + 3_600_000},"isRecurring":false,"reminderMinutes":[0]}"""
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        requests += "${request.method} $path ${request.body?.utf8().orEmpty()}".trim()
        val body = when {
            path == "/api/auth/session" -> """{"session":{"id":"s","userTimezone":"$zone","defaultView":"week","expiresAt":${System.currentTimeMillis() + 864_000_000}},
                "account":{"id":"$account","serverUrl":"x","username":"u","lastSyncStatus":"ok"}}"""
            path == "/api/calendars" -> """{"calendars":[${calendar("c", !hidden)},${calendar("d", true)}]}"""
            path == "/api/calendars/c" -> "{}".also { hidden = true }
            path == "/api/events" && request.method == "GET" -> """{"occurrences":[${event()}]}"""
            path == "/api/todos" -> """{"todos":[{"id":"t","objectId":"t","calendarId":"d","uid":"t","syncStatus":"synced",
                "summary":"Task","status":"NEEDS-ACTION","estimatedMinutes":30}]}"""
            path == "/api/conflicts" -> if (!conflict) """{"conflicts":[]}""" else """{"conflicts":[{"objectId":"o","calendarId":"c",
                "localSummary":"Mine","remoteSummary":"Old","localIcs":"x","remoteIcs":"y","remoteEtag":"e2"}]}"""
            path == "/api/conflicts/o/resolve" -> "{}".also { conflict = false; etag = "e2"; location = "New room" }
            path == "/api/search" -> """{"results":[],"hasMore":false}"""
            path == "/api/events/u" && etag == "e1" -> {
                conflict = true
                return MockResponse(code = 409, body = """{"error":{"code":"ETAG_CONFLICT","message":"Changed"}}""")
            }
            else -> "{}"
        }
        return MockResponse(body = body)
    }

    @Before fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = answer(request)
        }
        server.start()
        model.api = CalvoraApi(server.url("/"), object : TokenStore { override var token: String? = "t" })
        model.mutable.value = UiState(signedIn = true)
        act { model.refresh(sync = false) }
    }

    @After fun stop() = server.close()

    private fun act(action: () -> Unit) {
        action()
        val deadline = System.nanoTime() + 10_000_000_000
        while (model.state.value.busy && System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        assertEquals(false, model.state.value.busy)
    }

    @Test fun `draft survives a conflict and is saved on top of the chosen version`() {
        model.openEvent(model.state.value.days.single().events.single())
        model.edit((model.state.value.editor!!.draft as EventDraft).copy(summary = "Mine"))
        act { model.saveDraft() }
        val conflict = model.state.value.conflicts.single()
        assertEquals("Mine", model.state.value.editor!!.draft.summary)
        act { model.resolve(conflict, local = false) }
        val draft = model.state.value.editor!!.draft as EventDraft
        assertEquals("Mine", draft.summary)
        assertEquals("New room", draft.location)
        assertTrue(model.state.value.conflicts.isEmpty())
        requests.clear()
        act { model.saveDraft() }
        assertNull(model.state.value.editor)
        assertEquals("""PATCH /api/events/u {"calendarId":"c","etag":"e2","scope":"all","recurrenceId":null,"summary":"Mine"}""",
            requests.first())
    }

    @Test fun `hiding a calendar removes its events and alerts but keeps tasks`() {
        WorkManagerTestInitHelper.initializeTestWorkManager(app)
        model.alerts.enable()
        act { model.refresh(sync = false) }
        fun plan() = model.alerts.prefs.getStringSet("plan", null)
        assertEquals(1, plan()?.size)
        assertEquals(1, model.state.value.days.size)
        act { model.setVisible(model.state.value.calendars.getValue("c"), false) }
        assertTrue("""PATCH /api/calendars/c {"visible":false}""" in requests)
        assertTrue(model.state.value.days.isEmpty())
        assertTrue(model.state.value.monthDays.isEmpty())
        assertEquals(0, plan()?.size)
        assertEquals(1, model.state.value.todos.size)
    }

    @Test fun `searches and opens a found task`() {
        act { model.search("  xy ") }
        assertEquals(0, model.state.value.search!!.results.size)
        model.openFoundTodo("t")
        assertEquals("Task", model.state.value.editor!!.draft.summary)
        model.closeEditor()
        act { model.openFoundTodo("missing") }
        assertNull(model.state.value.editor)
    }

    @Test fun `default calendars apply to new items and are not shared with another account`() {
        act { model.setPreferences(Preferences(eventCalendar = "d", hour24 = false)) }
        model.newDraft(task = false)
        assertEquals("d", model.state.value.editor!!.draft.calendarId)
        model.newDraft(task = true)
        assertEquals("c", model.state.value.editor!!.draft.calendarId)
        model.closeEditor()
        act { model.refresh(sync = false) }
        assertEquals(Preferences(eventCalendar = "d", hour24 = false), model.state.value.prefs)
        account = "b"
        act { model.refresh(sync = false) }
        assertEquals(Preferences(), model.state.value.prefs)
        account = "a"
        act { model.refresh(sync = false) }
        assertEquals(Preferences(), model.state.value.prefs)
    }

    @Test fun `creates at the second pass of a repeated hour`() {
        val second = Instant.parse("2027-10-31T01:00:00Z").atZone(zone)
        model.newDraft(task = false, at = second)
        val payload = eventPayload(model.state.value.editor!!.draft as EventDraft, zone).toString()
        assertTrue(payload, "\"start\":\"2027-10-31T01:00:00Z\",\"end\":\"2027-10-31T02:00:00Z\"" in payload)
    }
}
