package io.github.wikus12345yt.calvora.ui

import android.app.Application
import io.github.wikus12345yt.calvora.alerts.Alerts
import io.github.wikus12345yt.calvora.alerts.requestLock
import kotlinx.coroutines.sync.withLock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.wikus12345yt.calvora.R
import io.github.wikus12345yt.calvora.data.ApiException
import io.github.wikus12345yt.calvora.data.CalendarInfo
import io.github.wikus12345yt.calvora.data.CalvoraApi
import io.github.wikus12345yt.calvora.data.Conflict
import io.github.wikus12345yt.calvora.data.ConnectRequest
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.SearchResponse
import io.github.wikus12345yt.calvora.data.SessionStore
import io.github.wikus12345yt.calvora.data.Todo
import io.github.wikus12345yt.calvora.data.parseServerUrl
import java.io.IOException
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class UiState(
    val lastSync: Long? = null,
    val signedIn: Boolean = false,
    val busy: Boolean = false,
    val loaded: Boolean = false,
    val error: String? = null,
    val zone: ZoneId = ZoneId.systemDefault(),
    val calendars: Map<String, CalendarInfo> = emptyMap(),
    val days: List<AgendaDay> = emptyList(),
    val selected: LocalDate? = null,
    /** The month of the selected day, with the rest of its first and last week. */
    val monthDays: List<AgendaDay> = emptyList(),
    val conflicts: List<Conflict> = emptyList(),
    val todos: List<Todo> = emptyList(),
    val editor: EditorState? = null,
    val prefs: Preferences = Preferences(),
    val search: SearchResponse? = null,
)

/** Kept in the view model, so a draft survives screen rotation. */
data class EditorState(val initial: Draft, val draft: Draft = initial)

fun writableCalendars(state: UiState, forTasks: Boolean): List<CalendarInfo> = state.calendars.values.filter {
    !it.readOnly && (if (forTasks) it.supportsVtodo else it.supportsVevent)
}

private fun canEdit(state: UiState, calendarId: String, objectId: String, syncStatus: String) =
    state.calendars[calendarId]?.readOnly == false && syncStatus == "synced" && state.conflicts.none { it.objectId == objectId }

internal fun canEdit(state: UiState, event: EventOccurrence) = canEdit(state, event.calendarId, event.objectId, event.syncStatus)

internal fun canEdit(state: UiState, todo: Todo) = canEdit(state, todo.calendarId, todo.objectId, todo.syncStatus)

class AppViewModel(private val app: Application) : AndroidViewModel(app) {
    internal val alerts = Alerts(app)
    private val store = SessionStore(app)
    private val preferences = PreferenceStore(app)
    internal var api: CalvoraApi? = null
    internal val mutable = MutableStateFlow(UiState())
    val state = mutable.asStateFlow()
    val savedServer get() = store.server.orEmpty()

    init {
        val url = store.server?.let(::parseServerUrl)
        if (url != null && store.token != null) {
            api = CalvoraApi(url, store)
            mutable.update { it.copy(signedIn = true) }
            refresh(sync = false)
        } else {
            alerts.clear()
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
            alerts.clear()
            store.server = url.toString()
            api = client
            mutable.update { it.copy(signedIn = true) }
            load(client)
        }
    }

    fun checkSession() {
        if (api != null && mutable.value.signedIn && !mutable.value.busy && store.token == null) {
            alerts.clear()
            api = null
            mutable.value = UiState(error = app.getString(R.string.error_session))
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

    fun selectDate(date: LocalDate) {
        val state = mutable.value
        if (state.busy) return
        if (state.selected?.withDayOfMonth(1) == date.withDayOfMonth(1)) {
            mutable.update { it.copy(selected = date) }
            return
        }
        run { load(api ?: return@run, date) }
    }

    fun setVisible(calendar: CalendarInfo, visible: Boolean) = run {
        val client = api ?: return@run
        client.setCalendarVisible(calendar.id, visible)
        load(client)
    }

    fun setPreferences(value: Preferences) {
        if (!mutable.value.loaded) return // The saved preferences may still belong to another account.
        preferences.save(value)
        mutable.update { it.copy(prefs = value) }
    }

    fun search(query: String) = run {
        val found = (api ?: return@run).search(query.trim())
        mutable.update { it.copy(search = found) }
    }

    fun clearSearch() = mutable.update { it.copy(search = null) }

    fun openFoundTodo(objectId: String) {
        fun show(): Boolean {
            val state = mutable.value
            val todo = state.todos.firstOrNull { it.objectId == objectId } ?: return false
            if (canEdit(state, todo)) openTodo(todo)
            else mutable.update { it.copy(error = app.getString(R.string.not_editable)) }
            return true
        }
        if (!show()) run {
            load(api ?: return@run)
            show()
        }
    }

    fun resolve(conflict: Conflict, local: Boolean) = run {
        val client = api ?: return@run
        if (conflict !in client.conflicts()) {
            load(client)
            mutable.update { it.copy(error = app.getString(R.string.changed_again)) }
            return@run
        }
        client.resolveConflict(conflict.objectId, local)
        mutable.update { it.copy(conflicts = it.conflicts - conflict) }
        load(client)
    }

    fun openEvent(event: EventOccurrence) = open(eventDraft(event, mutable.value.zone))

    fun openTodo(todo: Todo) = open(todoDraft(todo, mutable.value.zone))

    fun newDraft(task: Boolean, date: LocalDate? = null, at: ZonedDateTime? = null) {
        val calendars = writableCalendars(mutable.value, task)
        val preferred = mutable.value.prefs.run { if (task) taskCalendar else eventCalendar }
        val calendar = calendars.firstOrNull { it.id == preferred } ?: calendars.firstOrNull { it.visible } ?: calendars.firstOrNull() ?: return
        val now = LocalDateTime.now(mutable.value.zone)
        val nextHour = now.truncatedTo(ChronoUnit.HOURS).plusHours(1)
        val start = at?.toLocalDateTime() ?: if (date == null || date == nextHour.toLocalDate() && date == now.toLocalDate()) nextHour
            else date.atTime(9, 0)
        open(if (task) TodoDraft(null, calendar.id) else EventDraft(null, calendar.id, start = start, end = start.plusHours(1),
            laterOffset = at != null && at != at.withEarlierOffsetAtOverlap()))
    }

    /** Opens a new, unsaved event with the content of the editor. */
    fun duplicateEvent() = mutable.update { state ->
        val draft = state.editor?.draft as? EventDraft
        val original = draft?.original
        if (state.busy || original == null) state else state.copy(error = null, editor = EditorState(
            duplicate(eventDraft(original, state.zone), original), duplicate(draft, original)))
    }

    private fun open(draft: Draft) = mutable.update { it.copy(editor = EditorState(draft), error = null) }

    fun edit(draft: Draft) = mutable.update { if (it.busy) it else it.copy(editor = it.editor?.copy(draft = draft)) }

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
        alerts.clear()
        try {
            api?.logout()
        } finally {
            api = null
            mutable.value = UiState(busy = true)
        }
    }

    fun dismissError() = mutable.update { it.copy(error = null) }

    private suspend fun load(client: CalvoraApi, selected: LocalDate? = mutable.value.selected) {
        val info = client.session()
        val zone = try {
            ZoneId.of(info.session.userTimezone)
        } catch (e: java.time.DateTimeException) {
            ZoneId.systemDefault()
        }
        val today = LocalDate.now(zone)
        val calendars = client.calendars().associateBy { it.id }
        val date = selected ?: today
        val first = date.withDayOfMonth(1)
        val monthEnd = first.plusMonths(1)
        val shownFrom = first.minusDays(6)
        val shownUntil = monthEnd.plusDays(6)
        // Include the whole UTC day, because all-day events are stored as UTC midnights.
        val nearby = first >= today.minusDays(45) && monthEnd <= today.plusDays(100)
        suspend fun range(from: LocalDate, until: LocalDate) = client.events(
            from.minusDays(1).atStartOfDay(zone).toInstant().toString(),
            until.plusDays(1).atStartOfDay(zone).toInstant().toString(),
            zone.id,
        ).filter { calendars[it.calendarId]?.visible == true }
        val agendaEnd = today.plusDays(AGENDA_DAYS)
        val events = if (nearby) range(minOf(shownFrom, today), maxOf(shownUntil, agendaEnd)) else range(today, agendaEnd)
        alerts.replace(events, zone, info)
        val month = if (nearby) events else range(shownFrom, shownUntil)
        val monthDays = agendaDays(month, zone, shownFrom, ChronoUnit.DAYS.between(shownFrom, shownUntil))
        val todos = client.todos()
        val conflicts = client.conflicts()
        val prefs = preferences.load("${store.server}|${info.account.id}")
        mutable.update {
            it.copy(prefs = prefs, editor = it.editor?.let { editor -> rebase(editor, month + events, todos, zone) },
                lastSync = info.account.lastSyncAt, selected = date, monthDays = monthDays, conflicts = conflicts,
                loaded = true, zone = zone, calendars = calendars, days = agendaDays(events, zone, today), todos = todos)
        }
    }

    /** Runs one request at a time, so an older answer cannot replace a newer one. */
    private fun run(block: suspend () -> Unit) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            try {
                requestLock.withLock { block() }
            } catch (e: IOException) {
                if (e is ApiException && e.isSessionExpired && mutable.value.signedIn) {
                    alerts.clear()
                    store.token = null
                    api = null
                    mutable.value = UiState(busy = true, error = app.getString(R.string.error_session))
                } else {
                    if (e is ApiException && e.isConflict) {
                        try {
                            val conflicts = api?.conflicts().orEmpty()
                            mutable.update { it.copy(conflicts = conflicts) }
                        } catch (_: IOException) { /* Keep the draft if the conflict cannot be retrieved. */ }
                    }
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
