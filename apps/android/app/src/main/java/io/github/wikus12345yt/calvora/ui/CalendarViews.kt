package io.github.wikus12345yt.calvora.ui
import io.github.wikus12345yt.calvora.R
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.WeekFields
import androidx.compose.ui.platform.LocalConfiguration

internal fun monthCells(day: LocalDate, weekStart: DayOfWeek): List<LocalDate?> {
    val first = day.withDayOfMonth(1)
    val offset = Math.floorMod(first.dayOfWeek.value - weekStart.value, 7)
    val length = first.lengthOfMonth()
    return List((offset + length + 6) / 7 * 7) { index ->
        (index - offset + 1).takeIf { it in 1..length }?.let(first::withDayOfMonth)
    }
}

@Composable
internal fun MonthScreen(state: UiState, model: AppViewModel) {
    val day = state.selected ?: return
    val today = LocalDate.now(state.zone)
    val locale = LocalConfiguration.current.locales[0]
    val first = if (locale.language == "pl" && locale.country.isEmpty()) DayOfWeek.MONDAY
        else WeekFields.of(locale).firstDayOfWeek
    val full = DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL).withLocale(locale)
    val days = remember(state.monthDays) { state.monthDays.associateBy { it.date } }
    val selectedEvents = days[day]?.events.orEmpty()
    val colors = MaterialTheme.colorScheme
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                for (step in listOf(-1L, 1L)) {
                    val label = stringResource(if (step < 0) R.string.prev_month else R.string.next_month)
                    IconButton(onClick = { model.selectDate(day.plusMonths(step)) }, enabled = !state.busy,
                        modifier = Modifier.semantics { contentDescription = label }) {
                        Text(if (step < 0) "‹" else "›", style = MaterialTheme.typography.headlineMedium)
                    }
                    if (step < 0) Text(day.format(DateTimeFormatter.ofPattern("LLLL yyyy", locale)),
                        Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium)
                }
            }
            Row {
                repeat(7) { i ->
                    Text(first.plus(i.toLong()).getDisplayName(TextStyle.SHORT, locale), Modifier.weight(1f),
                        textAlign = TextAlign.Center, color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
                }
            }
            for (week in monthCells(day, first).chunked(7)) Row {
                for (date in week) {
                    if (date == null) { Spacer(Modifier.weight(1f)); continue }
                    val active = day == date
                    val count = days[date]?.events?.size ?: 0
                    val label = stringResource(R.string.event_count, date.format(full), count)
                    val ink = when {
                        active -> colors.onPrimary
                        today == date -> colors.primary
                        else -> colors.onSurface
                    }
                    Column(Modifier.weight(1f).heightIn(min = 48.dp)
                        .background(when {
                            active -> colors.primary
                            today == date -> colors.secondaryContainer
                            else -> colors.surface
                        }, MaterialTheme.shapes.medium)
                        .clickable(enabled = !state.busy) { model.selectDate(date) }
                        .semantics { contentDescription = label; selected = active },
                        verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(date.dayOfMonth.toString(), color = ink)
                        Row(Modifier.height(6.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            repeat(minOf(3, count)) { Box(Modifier.size(5.dp).background(ink, CircleShape)) }
                        }
                    }
                }
            }
            Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(day.format(full), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                TextButton(onClick = { model.selectDate(today) }, enabled = !state.busy) { Text(stringResource(R.string.go_today)) }
            }
            if (selectedEvents.isEmpty()) Text(stringResource(R.string.empty_day), Modifier.padding(16.dp))
        }
        items(selectedEvents, key = { it.id }) { EventRow(it, state, model) }
    }
}

@Composable
internal fun ConflictPanel(state: UiState, model: AppViewModel) {
    var open by rememberSaveable { mutableStateOf(false) }
    val conflict = state.conflicts.first()
    var choice by remember(conflict) { mutableStateOf<Boolean?>(null) }
    var details by remember(conflict) { mutableStateOf(false) }
    TextButton(onClick = { open = true }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.conflicts, state.conflicts.size), color = MaterialTheme.colorScheme.error)
    }
    if (!open) return
    fun close() { open = false; choice = null; details = false }
    AlertDialog(onDismissRequest = ::close, title = { Text(stringResource(R.string.compare)) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(state.calendars[conflict.calendarId]?.displayName.orEmpty())
            Text(stringResource(R.string.local_item, conflict.localSummary ?: stringResource(R.string.untitled)))
            Text(stringResource(R.string.remote_item, conflict.remoteSummary ?: stringResource(R.string.untitled)))
            TextButton(onClick = { details = !details }) { Text(stringResource(R.string.details)) }
            if (details) {
                Text(stringResource(R.string.local_item, conflict.localIcs), style = MaterialTheme.typography.bodySmall)
                Text(stringResource(R.string.remote_item, conflict.remoteIcs.orEmpty()), style = MaterialTheme.typography.bodySmall)
            }
            if (choice == null) {
                OutlinedButton(onClick = { choice = false }) { Text(stringResource(R.string.keep_remote)) }
                OutlinedButton(onClick = { choice = true }, enabled = !conflict.remoteEtag.isNullOrBlank() &&
                    state.calendars[conflict.calendarId]?.readOnly == false) { Text(stringResource(R.string.keep_local)) }
            } else Text(stringResource(if (choice == true) R.string.replace_remote else R.string.replace_local))
        }
    }, confirmButton = {
        choice?.let { local -> TextButton(onClick = { close(); model.resolve(conflict, local) }) {
            Text(stringResource(R.string.confirm))
        } }
    }, dismissButton = { TextButton(onClick = ::close) { Text(stringResource(R.string.cancel)) } })
}
