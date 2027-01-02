package io.github.wikus12345yt.calvora.ui

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.wikus12345yt.calvora.R
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
fun CalvoraApp(model: AppViewModel) {
    val state by model.state.collectAsStateWithLifecycle()
    val editor = state.editor
    // Keeps the tab and scroll position while the editor is open.
    val saved = rememberSaveableStateHolder()
    val hour24 = state.prefs.hour24 ?: DateFormat.is24HourFormat(LocalContext.current)
    CompositionLocalProvider(LocalHour24 provides hour24) {
        when {
            !state.signedIn -> ConnectScreen(state, model)
            editor != null -> EditorScreen(editor, state, model)
            else -> saved.SaveableStateProvider("home") { HomeScreen(state, model) }
        }
    }
}

@Composable
internal fun ErrorText(state: UiState, model: AppViewModel) {
    val error = state.error ?: return
    Row(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.errorContainer).padding(start = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(error, Modifier.weight(1f).padding(vertical = 8.dp), color = MaterialTheme.colorScheme.onErrorContainer)
        TextButton(onClick = model::dismissError) { Text(stringResource(R.string.dismiss)) }
    }
}

@Composable
private fun ConnectScreen(state: UiState, model: AppViewModel) {
    var server by rememberSaveable { mutableStateOf(model.savedServer) }
    var davUrl by rememberSaveable { mutableStateOf("") }
    var username by rememberSaveable { mutableStateOf("") }
    // Deliberately not saveable: the password must not reach the saved instance state.
    var password by remember { mutableStateOf("") }
    val uri = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false)
    Scaffold { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.connect_title), style = MaterialTheme.typography.headlineSmall)
            ErrorText(state, model)
            OutlinedTextField(server, { server = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(stringResource(R.string.server)) },
                supportingText = { Text(stringResource(R.string.server_hint)) }, keyboardOptions = uri)
            OutlinedTextField(davUrl, { davUrl = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(stringResource(R.string.dav_url)) },
                supportingText = { Text(stringResource(R.string.dav_url_hint)) }, keyboardOptions = uri)
            OutlinedTextField(username, { username = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(stringResource(R.string.username)) },
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
            OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text(stringResource(R.string.password)) },
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            Button(
                onClick = { model.connect(server, davUrl, username, password) },
                enabled = !state.busy && server.isNotBlank() && davUrl.isNotBlank() &&
                    username.isNotBlank() && password.isNotEmpty(),
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            ) { Text(stringResource(if (state.busy) R.string.connecting else R.string.connect)) }
        }
    }
}

private const val TASKS = 1
private const val DAY = 2

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeScreen(state: UiState, model: AppViewModel) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var searching by rememberSaveable { mutableStateOf(false) }
    fun closeSearch() {
        searching = false
        model.clearSearch()
    }
    Scaffold(floatingActionButton = {
        if (!searching) AddButton(tab == TASKS, state, model, state.selected.takeIf { tab >= DAY })
    }, topBar = {
        TopAppBar(title = { Text(stringResource(R.string.app_name)) }, actions = {
            TextButton(onClick = { if (searching) closeSearch() else searching = true }, enabled = state.loaded) {
                Text(stringResource(if (searching) R.string.close_search else R.string.search))
            }
            AlertSettings(model, state)
            HomeMenu(state, model)
        })
    }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            if (searching) {
                ErrorText(state, model)
                SearchPane(state, model, ::closeSearch) { result ->
                    closeSearch()
                    if (result.componentType == "VTODO") {
                        tab = TASKS
                        model.openFoundTodo(result.objectId)
                    } else resultDate(result, state.zone)?.let {
                        tab = DAY
                        model.selectDate(it)
                    }
                }
                return@Column
            }
            PrimaryScrollableTabRow(tab, edgePadding = 0.dp, minTabWidth = 72.dp) {
                listOf(R.string.agenda, R.string.tasks, R.string.day, R.string.week, R.string.month).forEachIndexed { index, label ->
                    Tab(tab == index, onClick = { tab = index }, unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant) {
                        Text(stringResource(label), Modifier.padding(horizontal = 4.dp, vertical = 14.dp), maxLines = 1,
                            style = MaterialTheme.typography.titleSmall)
                    }
                }
            }
            ErrorText(state, model)
            ConflictPanel(state, model)
            PullToRefreshBox(state.busy, onRefresh = { model.refresh() }, Modifier.fillMaxSize()) {
                when (tab) {
                    0 -> AgendaList(state, model)
                    TASKS -> TodoList(state, model)
                    DAY, DAY + 1 -> HourlyScreen(state, model, week = tab > DAY) { tab = DAY; model.selectDate(it) }
                    else -> MonthScreen(state, model)
                }
            }
        }
    }
}

@Composable
private fun HomeMenu(state: UiState, model: AppViewModel) {
    var menu by remember { mutableStateOf(false) }
    var dialog by rememberSaveable { mutableIntStateOf(0) }
    val label = stringResource(R.string.more)
    Box {
        IconButton(onClick = { menu = true }, modifier = Modifier.semantics { contentDescription = label }) {
            Text("⋮", style = MaterialTheme.typography.titleLarge)
        }
        DropdownMenu(menu, onDismissRequest = { menu = false }) {
            for (item in listOf(R.string.calendars, R.string.preferences)) {
                DropdownMenuItem(text = { Text(stringResource(item)) }, enabled = state.loaded,
                    onClick = { menu = false; dialog = if (item == R.string.calendars) 1 else 2 })
            }
            DropdownMenuItem(text = { Text(stringResource(R.string.sign_out)) }, enabled = !state.busy,
                onClick = { menu = false; model.logout() })
        }
    }
    if (dialog == 1) CalendarsDialog(state, model) { dialog = 0 }
    if (dialog == 2) PreferencesDialog(state, model) { dialog = 0 }
}

@Composable
private fun AgendaList(state: UiState, model: AppViewModel) {
    val today = LocalDate.now(state.zone)
    val format = remember { DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 88.dp)) {
        if (state.loaded && state.days.isEmpty()) item { EmptyText(R.string.no_events) }
        for (day in state.days) {
            item(key = day.date.toString()) {
                val label = day.date.format(format)
                Text(
                    if (day.date == today) stringResource(R.string.today, label) else label,
                    Modifier.padding(16.dp, 16.dp, 16.dp, 4.dp),
                    color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall,
                )
            }
            items(day.events, key = { "${day.date}/${it.id}" }) { EventRow(it, state, model) }
        }
    }
}

@Composable
internal fun EventRow(event: EventOccurrence, state: UiState, model: AppViewModel) {
    val calendar = state.calendars[event.calendarId]
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .clickable(enabled = !state.busy && canEdit(state, event)) { model.openEvent(event) }
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            if (event.isAllDay) stringResource(R.string.all_day)
            else timeText(event.startUtcMs, state.zone) + "\n" + timeText(event.endUtcMs, state.zone),
            Modifier.width(72.dp), style = MaterialTheme.typography.bodySmall,
        )
        Box(Modifier.size(10.dp).background(calendarColor(calendar?.color), CircleShape))
        Column(Modifier.weight(1f)) {
            Text(event.summary.ifBlank { stringResource(R.string.untitled) })
            val details = listOfNotNull(event.location?.takeIf { it.isNotBlank() }, calendar?.displayName)
            Text(details.joinToString(" · "), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun TodoList(state: UiState, model: AppViewModel) {
    val now = Instant.now()
    val sorted = remember(state.todos) {
        state.todos.filter { it.status != "CANCELLED" }
            .sortedWith(compareBy({ it.status == "COMPLETED" }, { it.dueAtUtc ?: Long.MAX_VALUE }, { it.summary }))
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 88.dp)) {
        if (state.loaded && sorted.isEmpty()) item { EmptyText(R.string.no_tasks) }
        items(sorted, key = { it.id }) { TodoRow(it, state, now, model) }
    }
}

@Composable
private fun TodoRow(todo: Todo, state: UiState, now: Instant, model: AppViewModel) {
    val done = todo.status == "COMPLETED"
    val writable = !state.busy && canEdit(state, todo)
    val title = todo.summary.ifBlank { stringResource(R.string.untitled) }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(enabled = writable) { model.openTodo(todo) }
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(done, { model.setDone(todo, it) }, Modifier.semantics { contentDescription = title },
            enabled = writable)
        Column(Modifier.weight(1f)) {
            Text(title, textDecoration = if (done) TextDecoration.LineThrough else null)
            dueDate(todo, state.zone)?.let { date ->
                val day = date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
                val label = if (todo.dueIsAllDay) day else "$day, ${timeText(todo.dueAtUtc!!, state.zone)}"
                val overdue = isOverdue(todo, state.zone, now)
                Text(
                    stringResource(if (overdue) R.string.overdue else R.string.due, label),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.run { if (overdue) error else onSurfaceVariant },
                )
            }
        }
    }
}

@Composable
internal fun EmptyText(text: Int) = Text(stringResource(text), Modifier.padding(24.dp))

internal fun calendarColor(hex: String?): Color = try {
    Color((hex ?: "#4338ca").toColorInt())
} catch (e: IllegalArgumentException) {
    Color(0xFF4338CA)
}

@Composable
private fun AddButton(task: Boolean, state: UiState, model: AppViewModel, date: LocalDate?) {
    if (writableCalendars(state, task).isEmpty()) return
    ExtendedFloatingActionButton(onClick = { if (!state.busy) model.newDraft(task, date) }) {
        Text(stringResource(if (task) R.string.new_task else R.string.new_event))
    }
}
