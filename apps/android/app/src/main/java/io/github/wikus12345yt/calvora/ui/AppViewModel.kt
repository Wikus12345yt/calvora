package io.github.wikus12345yt.calvora.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.wikus12345yt.calvora.R
import io.github.wikus12345yt.calvora.data.ApiException
import io.github.wikus12345yt.calvora.data.CalendarInfo
import io.github.wikus12345yt.calvora.data.CalvoraApi
import io.github.wikus12345yt.calvora.data.ConnectRequest
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.SessionStore
import io.github.wikus12345yt.calvora.data.Todo
import io.github.wikus12345yt.calvora.data.parseServerUrl
import java.io.IOException
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class UiState(
    val signedIn: Boolean = false,
    val busy: Boolean = false,
    val loaded: Boolean = false,
    val error: String? = null,
    val zone: ZoneId = ZoneId.systemDefault(),
    val calendars: Map<String, CalendarInfo> = emptyMap(),
    val days: List<AgendaDay> = emptyList(),
    val todos: List<Todo> = emptyList(),
    val editor: EditorState? = null,
)

/** Kept in the view model, so a draft survives screen rotation. */
data class EditorState(val initial: Draft, val draft: Draft = initial)

fun writableCalendars(state: UiState, forTasks: Boolean): List<CalendarInfo> = state.calendars.values.filter {
    !it.readOnly && (if (forTasks) it.supportsVtodo else it.supportsVevent)
}

class AppViewModel(private val app: Application) : AndroidViewModel(app) {
    private val store = SessionStore(app)
    private var api: CalvoraApi? = null
    internal val mutable = MutableStateFlow(UiState())
    val state = mutable.asStateFlow()
    val savedServer get() = store.server.orEmpty()

    init {
        val url = store.server?.let(::parseServerUrl)
        if (url != null && store.token != null) {
            api = CalvoraApi(url, store)
            mutable.update { it.copy(signedIn = true) }
            refresh(sync = false)
        }
    }

    fun connect(server: String, davUrl: String, username: String, password: String) {
        val url = parseServerUrl(server)
        if (url == null) {
            mutable.update { it.copy(error = app.getString(R.string.error_server_url)) }
            return
        }
        run {
            val client = CalvoraApi(url, store)
            client.connect(ConnectRequest(davUrl.trim(), username.trim(), password, ZoneId.systemDefault().id))
            store.server = url.toString()
            api = client
            mutable.update { it.copy(signedIn = true) }
            load(client)
        }
    }

    fun refresh(sync: Boolean = true) = run {
        val client = api ?: return@run
        if (sync) client.sync()
        load(client)
    }

    fun setDone(todo: Todo, done: Boolean) = run {
        val client = api ?: return@run
        val saved = client.updateTodo(todo.uid, buildJsonObject {
            put("calendarId", todo.calendarId)
            put("etag", todo.etag)
            put("status", if (done) "COMPLETED" else "NEEDS-ACTION")
            put("percentComplete", if (done) 100 else 0)
        })
        mutable.update { s -> s.copy(todos = s.todos.map { if (it.objectId == saved.objectId) saved else it }) }
    }

    fun openEvent(event: EventOccurrence) = open(eventDraft(event, mutable.value.zone))

    fun openTodo(todo: Todo) = open(todoDraft(todo, mutable.value.zone))

    fun newDraft(task: Boolean) {
        val calendars = writableCalendars(mutable.value, task)
        val calendar = calendars.firstOrNull { it.visible } ?: calendars.firstOrNull() ?: return
        val start = LocalDateTime.now(mutable.value.zone).truncatedTo(ChronoUnit.HOURS).plusHours(1)
        open(if (task) TodoDraft(null, calendar.id) else EventDraft(null, calendar.id, start = start, end = start.plusHours(1)))
    }

    private fun open(draft: Draft) = mutable.update { it.copy(editor = EditorState(draft), error = null) }

    fun edit(draft: Draft) = mutable.update { it.copy(editor = it.editor?.copy(draft = draft)) }

    fun closeEditor() = mutable.update { it.copy(editor = null, error = null) }

    fun saveDraft() = change { client, draft, zone ->
        when (draft) {
            is EventDraft -> eventPayload(draft, zone).let { payload ->
                draft.original?.let { client.updateEvent(it.uid, payload) } ?: client.createEvent(payload)
            }
            is TodoDraft -> todoPayload(draft, zone).let { payload ->
                draft.original?.let { client.updateTodo(it.uid, payload) } ?: client.createTodo(payload)
            }
        }
    }

    fun deleteDraft() = change { client, draft, _ ->
        when (draft) {
            is EventDraft -> draft.original?.let { client.deleteEvent(it, draft.entireSeries) }
            is TodoDraft -> draft.original?.let { client.deleteTodo(it) }
        }
    }

    /** Closes the editor only after the server confirmed the change, so a failure keeps the draft. */
    private fun change(write: suspend (CalvoraApi, Draft, ZoneId) -> Unit) = run {
        val client = api ?: return@run
        val draft = mutable.value.editor?.draft ?: return@run
        write(client, draft, mutable.value.zone)
        mutable.update { it.copy(editor = null) }
        load(client)
    }

    fun logout() = run {
        try {
            api?.logout()
        } finally {
            api = null
            mutable.value = UiState(busy = true)
        }
    }

    fun dismissError() = mutable.update { it.copy(error = null) }

    private suspend fun load(client: CalvoraApi) {
        val info = client.session()
        val zone = try {
            ZoneId.of(info.session.userTimezone)
        } catch (e: java.time.DateTimeException) {
            ZoneId.systemDefault()
        }
        val today = LocalDate.now(zone)
        val calendars = client.calendars().associateBy { it.id }
        // Include the whole UTC day, because all-day events are stored as UTC midnights.
        val events = client.events(
            today.minusDays(1).atStartOfDay(zone).toInstant().toString(),
            today.plusDays(AGENDA_DAYS + 1).atStartOfDay(zone).toInstant().toString(),
            zone.id,
        ).filter { calendars[it.calendarId]?.visible == true }
        val todos = client.todos()
        mutable.update {
            it.copy(loaded = true, zone = zone, calendars = calendars, days = agendaDays(events, zone, today), todos = todos)
        }
    }

    /** Runs one request at a time, so an older answer cannot replace a newer one. */
    private fun run(block: suspend () -> Unit) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            try {
                block()
            } catch (e: IOException) {
                if (e is ApiException && e.isSessionExpired && mutable.value.signedIn) {
                    store.token = null
                    api = null
                    mutable.value = UiState(busy = true, error = app.getString(R.string.error_session))
                } else {
                    val text = when {
                        e !is ApiException -> app.getString(R.string.error_network)
                        e.isConflict -> app.getString(R.string.error_conflict)
                        else -> e.message
                    }
                    mutable.update { it.copy(error = text) }
                }
            } finally {
                mutable.update { it.copy(busy = false) }
            }
        }
    }
}
