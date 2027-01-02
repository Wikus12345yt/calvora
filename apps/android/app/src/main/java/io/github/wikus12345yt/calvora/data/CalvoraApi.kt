package io.github.wikus12345yt.calvora.data

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

private const val SESSION_COOKIE = "calvora_session"

class ApiException(val status: Int, val code: String, message: String) : IOException(message) {
    /** A rejected CalDAV password is also a 401, but the Calvora session is still valid then. */
    val isSessionExpired get() = status == 401 && code != "CALDAV_AUTH_FAILED"
    val isConflict get() = status == 409
}

interface TokenStore {
    var token: String?
}

/** Accepts an HTTPS Calvora address, adding the scheme if it was left out. */
fun parseServerUrl(input: String): HttpUrl? {
    val text = input.trim()
    val url = (if ("://" in text) text else "https://$text").toHttpUrlOrNull() ?: return null
    val clean = url.isHttps && url.username.isEmpty() && url.password.isEmpty() &&
        url.query == null && url.fragment == null
    return url.takeIf { clean }
}

class CalvoraApi(private val baseUrl: HttpUrl, private val tokens: TokenStore) {
    private val json = Json { ignoreUnknownKeys = true }

    // Redirects could send the session or password to another host.
    private val reader = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    // A silently repeated POST could create a second event.
    private val writer = reader.newBuilder().retryOnConnectionFailure(false).build()

    suspend fun connect(request: ConnectRequest): SessionInfo {
        val (info, token) = send(
            "POST", url("auth", "connect"), json.encodeToString(request), authenticated = false,
        ) { response, body -> json.decodeFromString<SessionInfo>(body) to sessionToken(response) }
        tokens.token = token ?: throw ApiException(200, "NO_SESSION", "The server did not start a session.")
        return info
    }

    suspend fun session(): SessionInfo = get(url("auth", "session"))

    /** Signs out on this device even if the server cannot be reached. */
    suspend fun logout() {
        try {
            send("POST", url("auth", "logout"), "") { _, _ -> }
        } finally {
            tokens.token = null
        }
    }

    suspend fun calendars(): List<CalendarInfo> = get<CalendarList>(url("calendars")).calendars

    suspend fun setCalendarVisible(id: String, visible: Boolean) =
        send("PATCH", url("calendars", id), """{"visible":$visible}""") { _, _ -> }

    suspend fun search(query: String): SearchResponse = get(url("search", query = mapOf("q" to query)))

    suspend fun sync() = send("POST", url("sync"), "{}") { _, _ -> }

    suspend fun events(startIso: String, endIso: String, timezone: String): List<EventOccurrence> =
        get<EventList>(
            url("events", query = mapOf("start" to startIso, "end" to endIso, "tz" to timezone)),
        ).occurrences

    /** Payloads are JSON objects because the API treats a missing field and null differently. */
    suspend fun createEvent(payload: JsonObject) = send("POST", url("events"), payload.toString()) { _, _ -> }

    suspend fun updateEvent(uid: String, payload: JsonObject) =
        send("PATCH", url("events", uid), payload.toString()) { _, _ -> }

    suspend fun deleteEvent(event: EventOccurrence, entireSeries: Boolean) {
        val query = mapOf(
            "calendarId" to event.calendarId,
            "etag" to event.etag,
            "scope" to if (entireSeries || !event.isRecurring) "all" else "this",
            "recurrenceId" to (event.recurrenceId ?: event.start).takeIf { event.isRecurring && !entireSeries },
        )
        send("DELETE", url("events", event.uid, query = query)) { _, _ -> }
    }

    suspend fun todos(): List<Todo> = get<TodoList>(url("todos", query = mapOf("status" to "all"))).todos

    suspend fun createTodo(payload: JsonObject): Todo =
        send("POST", url("todos"), payload.toString()) { _, body -> json.decodeFromString<TodoResult>(body).todo }

    suspend fun updateTodo(uid: String, payload: JsonObject): Todo =
        send("PATCH", url("todos", uid), payload.toString()) { _, body ->
            json.decodeFromString<TodoResult>(body).todo
        }

    suspend fun deleteTodo(todo: Todo) {
        val query = mapOf("calendarId" to todo.calendarId, "etag" to todo.etag)
        send("DELETE", url("todos", todo.uid, query = query)) { _, _ -> }
    }

    suspend fun conflicts(): List<Conflict> = get<ConflictList>(url("conflicts")).conflicts

    suspend fun resolveConflict(objectId: String, keepLocal: Boolean) {
        val body = """{"resolution":"${if (keepLocal) "keep_local" else "keep_remote"}"}"""
        send("POST", url("conflicts", objectId, "resolve"), body) { _, _ -> }
    }

    private suspend inline fun <reified T> get(url: HttpUrl): T =
        send("GET", url) { _, body -> json.decodeFromString<T>(body) }

    private fun url(vararg path: String, query: Map<String, String?> = emptyMap()): HttpUrl =
        baseUrl.newBuilder().apply {
            if (baseUrl.pathSegments.last().isEmpty()) removePathSegment(baseUrl.pathSize - 1)
            addPathSegment("api")
            path.forEach { addPathSegment(it) }
            query.forEach { (name, value) -> if (value != null) addQueryParameter(name, value) }
        }.build()

    private fun sessionToken(response: Response): String? = response.headers("Set-Cookie")
        .firstOrNull { it.startsWith("$SESSION_COOKIE=") }
        ?.substringAfter('=')?.substringBefore(';')?.takeIf { it.isNotEmpty() }

    private suspend fun <T> send(
        method: String,
        url: HttpUrl,
        body: String? = null,
        authenticated: Boolean = true,
        read: (Response, String) -> T,
    ): T {
        val request = Request.Builder().url(url)
            .method(method, body?.toRequestBody("application/json".toMediaType()))
            .header("Accept", "application/json")
            .apply { if (authenticated) tokens.token?.let { header("Cookie", "$SESSION_COOKIE=$it") } }
            .build()
        val client = if (method == "GET") reader else writer
        return runInterruptible(Dispatchers.IO) {
            client.newCall(request).execute().use { response ->
                val text = response.body.string()
                if (!response.isSuccessful) throw apiError(response.code, text)
                try {
                    read(response, text)
                } catch (e: SerializationException) {
                    throw ApiException(response.code, "INVALID_RESPONSE", "This address did not answer like a Calvora server.")
                }
            }
        }
    }

    private fun apiError(status: Int, text: String): ApiException {
        val detail = try {
            json.decodeFromString<ErrorBody>(text).error
        } catch (e: SerializationException) {
            null
        }
        return ApiException(status, detail?.code ?: "HTTP_$status", detail?.message ?: "HTTP $status")
    }
}
