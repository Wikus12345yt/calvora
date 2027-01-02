package io.github.wikus12345yt.calvora.data

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Headers.Companion.headersOf
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

private const val SESSION = """{"session":{"id":"s","accountId":"a","userTimezone":"Europe/Warsaw","defaultView":"week","expiresAt":1},
"account":{"id":"a","serverUrl":"https://dav.example.org/","username":"u","lastSyncAt":null,"lastSyncStatus":"ok","lastSyncError":null}}"""
private const val TODO = """{"id":"t","objectId":"o","calendarId":"c","uid":"u","etag":null,"syncStatus":"synced","summary":"Task",
"description":null,"status":"NEEDS-ACTION","dueAtUtc":null,"estimatedMinutes":30}"""

class CalvoraApiTest {
    private val server = MockWebServer()
    private val tokens = object : TokenStore { override var token: String? = null }
    private lateinit var api: CalvoraApi

    @Before fun start() {
        server.start()
        api = CalvoraApi(server.url("/"), tokens)
    }

    @After fun stop() = server.close()

    private fun reply(code: Int, body: String = "", vararg headers: String) =
        server.enqueue(MockResponse(code = code, headers = headersOf(*headers), body = body))

    private fun failure(block: suspend () -> Unit): ApiException {
        try {
            runBlocking { block() }
        } catch (e: ApiException) {
            return e
        }
        fail("Expected ApiException")
        throw AssertionError()
    }

    @Test fun `stores the session from connect and sends it only afterwards`() = runBlocking {
        tokens.token = "old"
        reply(200, SESSION, "Set-Cookie", "calvora_session=abc; Path=/; HttpOnly; Secure")
        reply(200, SESSION)
        api.connect(ConnectRequest("https://dav.example.org/", "u", "p", "Europe/Warsaw"))
        api.session()
        val connect = server.takeRequest()
        assertEquals("/api/auth/connect", connect.target)
        assertNull(connect.headers["Cookie"])
        assertEquals("calvora_session=abc", server.takeRequest().headers["Cookie"])
    }

    @Test fun `does not follow redirects with credentials`() {
        tokens.token = "abc"
        reply(302, "", "Location", server.url("/elsewhere").toString())
        assertEquals(302, failure { api.session() }.status)
        assertEquals(1, server.requestCount)
    }

    @Test fun `tells an expired session from a rejected CalDAV password`() {
        reply(401, """{"error":{"code":"UNAUTHORIZED","message":"Expired"}}""")
        reply(401, """{"error":{"code":"CALDAV_AUTH_FAILED","message":"Denied"}}""")
        assertTrue(failure { api.session() }.isSessionExpired)
        assertFalse(failure { api.sync() }.isSessionExpired)
    }

    @Test fun `reports pages that are not a Calvora API`() {
        reply(200, "<html></html>")
        reply(502, "<html></html>")
        assertEquals("INVALID_RESPONSE", failure { api.calendars() }.code)
        assertEquals("HTTP_502", failure { api.calendars() }.code)
    }

    @Test fun `escapes the UID once and keeps explicit nulls`() = runBlocking {
        reply(200, """{"todo":$TODO}""")
        val todo = api.updateTodo("a/b%2F c", buildJsonObject { put("calendarId", "c"); put("due", JsonNull) })
        val request = server.takeRequest()
        assertEquals("PATCH", request.method)
        assertEquals("/api/todos/a%2Fb%252F%20c", request.target)
        assertEquals("""{"calendarId":"c","due":null}""", request.body?.utf8())
        assertFalse(todo.dueIsAllDay)
    }

    @Test fun `clears the local session when logout fails`() {
        tokens.token = "abc"
        reply(500)
        failure { api.logout() }
        assertNull(tokens.token)
    }

    @Test fun `keeps a base path`() = runBlocking {
        for (base in listOf("/cal", "/cal/")) {
            reply(200, """{"todos":[]}""")
            CalvoraApi(server.url(base), tokens).todos()
            assertEquals("/cal/api/todos?status=all", server.takeRequest().target)
        }
    }

    @Test fun `accepts only clean HTTPS addresses`() {
        assertEquals("https://cal.example.org/", parseServerUrl(" cal.example.org ").toString())
        for (bad in listOf("", "http://cal.example.org", "https://u:p@cal.example.org", "https://cal.example.org/?a=1")) {
            assertNull(bad, parseServerUrl(bad))
        }
    }

    @Test fun `conflict endpoint supports unavailable remote data`() = runBlocking {
        reply(200, """{"conflicts":[{"objectId":"o","calendarId":"c","localSummary":"Local","remoteSummary":null,"remoteEtag":null,"localIcs":"A","remoteIcs":null,"uid":"u"}]}""")
        val conflict = api.conflicts().single()
        assertEquals("/api/conflicts", server.takeRequest().url.encodedPath)
        assertNull(conflict.remoteIcs)
        assertEquals("Local", conflict.localSummary)
    }

    @Test fun `encodes search text and changes visibility`() = runBlocking {
        reply(200, """{"results":[{"id":"e","objectId":"o","calendarId":"c","calendarName":"Work","componentType":"VEVENT",
            "summary":"Kawa","atUtcMs":1,"isAllDay":false}],"hasMore":true}""")
        reply(200, """{"calendar":{}}""")
        val found = api.search("50% & żół")
        assertEquals("50% & żół", server.takeRequest().url.queryParameter("q"))
        assertEquals("Kawa", found.results.single().summary)
        assertTrue(found.hasMore)
        api.setCalendarVisible("c", false)
        val request = server.takeRequest()
        assertEquals("PATCH /api/calendars/c", "${request.method} ${request.target}")
        assertEquals("""{"visible":false}""", request.body?.utf8())
    }
}
