package io.github.wikus12345yt.calvora.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import io.github.wikus12345yt.calvora.R
import io.github.wikus12345yt.calvora.data.SearchResult
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

internal fun resultDate(result: SearchResult, zone: ZoneId): LocalDate? = result.atUtcMs?.let {
    Instant.ofEpochMilli(it).atZone(if (result.isAllDay) ZoneOffset.UTC else zone).toLocalDate()
}

@Composable
internal fun SearchPane(state: UiState, model: AppViewModel, close: () -> Unit, open: (SearchResult) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val ready = !state.busy && query.trim().length >= 2
    fun submit() { if (ready) model.search(query) }
    BackHandler(onBack = close)
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(query, { query = it.take(120) }, Modifier.weight(1f), singleLine = true,
                label = { Text(stringResource(R.string.search_hint)) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { submit() }))
            TextButton(onClick = ::submit, enabled = ready) { Text(stringResource(R.string.find)) }
        }
        if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        val found = state.search ?: return@Column
        LazyColumn(Modifier.fillMaxSize()) {
            if (found.results.isEmpty()) item { EmptyText(R.string.no_results) }
            items(found.results, key = { it.componentType + it.id }) { result -> ResultRow(result, state) { open(result) } }
            if (found.hasMore) item { EmptyText(R.string.more_results) }
        }
    }
}

@Composable
private fun ResultRow(result: SearchResult, state: UiState, open: () -> Unit) {
    val task = result.componentType == "VTODO"
    // Search does not say whether a task is due on the whole day, but the loaded task does.
    val todo = if (task) state.todos.firstOrNull { it.objectId == result.objectId } else null
    val date = if (task) todo?.let { dueDate(it, state.zone) } else resultDate(result, state.zone)
    val details = listOfNotNull(stringResource(if (task) R.string.task_label else R.string.event_label),
        date?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)), result.calendarName)
    Column(Modifier.fillMaxWidth().heightIn(min = 56.dp)
        .clickable(enabled = !state.busy && (task || result.atUtcMs != null), onClick = open)
        .padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(result.summary.ifBlank { stringResource(R.string.untitled) })
        Text(details.joinToString(" · "), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
