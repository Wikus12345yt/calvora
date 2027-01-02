@file:OptIn(ExperimentalMaterial3Api::class)

package io.github.wikus12345yt.calvora.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import io.github.wikus12345yt.calvora.R
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

private class Question(val texts: List<Int>, val action: () -> Unit)

@Composable
fun EditorScreen(editor: EditorState, state: UiState, model: AppViewModel) {
    val draft = editor.draft
    var question by remember { mutableStateOf<Question?>(null) }
    val series = draft is EventDraft && draft.original?.isRecurring == true && draft.entireSeries
    fun close() {
        if (state.busy) return
        if (editor.draft == editor.initial) model.closeEditor()
        else question = Question(listOf(R.string.discard_question), model::closeEditor)
    }
    BackHandler { close() }

    Scaffold(topBar = {
        TopAppBar(
            title = {
                Text(stringResource(when (draft) {
                    is EventDraft -> if (draft.isNew) R.string.new_event else R.string.edit_event
                    is TodoDraft -> if (draft.isNew) R.string.new_task else R.string.edit_task
                }))
            },
            actions = {
                TextButton(onClick = { close() }, enabled = !state.busy) { Text(stringResource(R.string.cancel)) }
                TextButton(
                    onClick = {
                        val texts = listOfNotNull(
                            R.string.move_series_question.takeIf { series && timesChanged(draft, state.zone) },
                            R.string.repeat_question.takeIf { series && draft.repeatChanged },
                        )
                        if (texts.isEmpty()) model.saveDraft() else question = Question(texts, model::saveDraft)
                    },
                    enabled = !state.busy && draft.summary.isNotBlank() && (draft.isNew || draft != editor.initial) &&
                        (draft !is EventDraft || draft.validTimes),
                ) { Text(stringResource(if (state.busy) R.string.saving else R.string.save)) }
            },
        )
    }) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).imePadding().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ErrorText(state, model)
            ConflictPanel(state, model, when (draft) {
                is EventDraft -> draft.original?.objectId
                is TodoDraft -> draft.original?.objectId
            })
            TextInput(R.string.title, draft.summary, 500) {
                model.edit(when (draft) {
                    is EventDraft -> draft.copy(summary = it)
                    is TodoDraft -> draft.copy(summary = it)
                })
            }
            if (draft.isNew) CalendarField(draft, state, model)
            when (draft) {
                is EventDraft -> EventFields(draft, state, model)
                is TodoDraft -> TodoFields(draft, model)
            }
            if (draft is EventDraft && !draft.isNew) TextButton(onClick = model::duplicateEvent, enabled = !state.busy) {
                Text(stringResource(R.string.duplicate))
            }
            if (!draft.isNew) {
                TextButton(
                    onClick = {
                        question = Question(
                            listOf(when {
                                draft is TodoDraft -> R.string.delete_task_question
                                series -> R.string.delete_series_question
                                else -> R.string.delete_event_question
                            }),
                            model::deleteDraft,
                        )
                    },
                    enabled = !state.busy,
                ) { Text(stringResource(R.string.delete), color = MaterialTheme.colorScheme.error) }
            }
        }
    }

    question?.let { current ->
        AlertDialog(
            onDismissRequest = { question = null },
            text = { Text(current.texts.map { stringResource(it) }.joinToString("\n\n")) },
            confirmButton = {
                TextButton(onClick = { question = null; current.action() }) { Text(stringResource(R.string.confirm)) }
            },
            dismissButton = {
                TextButton(onClick = { question = null }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}

@Composable
private fun EventFields(draft: EventDraft, state: UiState, model: AppViewModel) {
    if (draft.original?.isRecurring == true) {
        SwitchRow(R.string.entire_series, draft.entireSeries) {
            // The rule belongs to the series, so one occurrence cannot keep an edited rule.
            model.edit(draft.copy(entireSeries = it, repeat = eventDraft(draft.original, state.zone).repeat))
        }
    }
    SwitchRow(R.string.all_day, draft.allDay) { model.edit(draft.withAllDay(it)) }
    Text(stringResource(R.string.starts), style = MaterialTheme.typography.labelLarge)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        DateButton(draft.start.toLocalDate()) { model.edit(draft.withStart(it.atTime(draft.start.toLocalTime()))) }
        if (!draft.allDay) TimeButton(draft.start.toLocalTime()) {
            model.edit(draft.withStart(draft.start.toLocalDate().atTime(it)))
        }
    }
    Text(stringResource(R.string.ends), style = MaterialTheme.typography.labelLarge)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        DateButton(draft.end.toLocalDate()) { model.edit(draft.copy(end = it.atTime(draft.end.toLocalTime()))) }
        if (!draft.allDay) TimeButton(draft.end.toLocalTime()) {
            model.edit(draft.copy(end = draft.end.toLocalDate().atTime(it)))
        }
    }
    if (!draft.validTimes) Text(stringResource(R.string.error_times), color = MaterialTheme.colorScheme.error)
    if (draft.canRepeat) RepeatField(draft) { model.edit(draft.copy(repeat = it)) }
    else if (draft.repeat == null) Text(stringResource(R.string.repeat_kept,
        draft.original?.rrule ?: stringResource(R.string.custom_dates)), style = MaterialTheme.typography.bodySmall)
    else Text("${stringResource(R.string.repeat_label)}: ${stringResource(draft.repeat.frequency.label)}")
    ReminderField(draft.reminders) { model.edit(draft.copy(reminders = it)) }
    TextInput(R.string.location, draft.location, 1000) { model.edit(draft.copy(location = it)) }
    TextInput(R.string.description, draft.description, 20_000, lines = 3) { model.edit(draft.copy(description = it)) }
}

@Composable
private fun TodoFields(draft: TodoDraft, model: AppViewModel) {
    Text(stringResource(R.string.due_label), style = MaterialTheme.typography.labelLarge)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        DateButton(draft.dueDate) { model.edit(draft.copy(dueDate = it)) }
        if (draft.dueDate != null) TimeButton(draft.dueTime) { model.edit(draft.copy(dueTime = it)) }
    }
    if (draft.dueDate != null) Row {
        TextButton(onClick = { model.edit(draft.copy(dueDate = null, dueTime = null)) }) {
            Text(stringResource(R.string.clear_due))
        }
        if (draft.dueTime != null) TextButton(onClick = { model.edit(draft.copy(dueTime = null)) }) {
            Text(stringResource(R.string.clear_time))
        }
    }
    TextInput(R.string.description, draft.description, 20_000, lines = 3) { model.edit(draft.copy(description = it)) }
}

@Composable
private fun TextInput(label: Int, value: String, max: Int, lines: Int = 1, onChange: (String) -> Unit) =
    OutlinedTextField(
        value, { if (it.length <= max || it.length < value.length) onChange(it) }, Modifier.fillMaxWidth(),
        label = { Text(stringResource(label)) }, singleLine = lines == 1, minLines = lines,
    )

@Composable
private fun SwitchRow(label: Int, checked: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(checked, role = Role.Switch, onValueChange = onChange),
    verticalAlignment = Alignment.CenterVertically,
) {
    Text(stringResource(label), Modifier.weight(1f))
    Switch(checked, onCheckedChange = null)
}

@Composable
private fun CalendarField(draft: Draft, state: UiState, model: AppViewModel) {
    var open by remember { mutableStateOf(false) }
    Column {
        Text(stringResource(R.string.calendar), style = MaterialTheme.typography.labelLarge)
        OutlinedButton(onClick = { open = true }) { Text(state.calendars[draft.calendarId]?.displayName.orEmpty()) }
        DropdownMenu(open, onDismissRequest = { open = false }) {
            writableCalendars(state, draft is TodoDraft).forEach { calendar ->
                DropdownMenuItem(text = { Text(calendar.displayName) }, onClick = {
                    open = false
                    model.edit(when (draft) {
                        is EventDraft -> draft.copy(calendarId = calendar.id)
                        is TodoDraft -> draft.copy(calendarId = calendar.id)
                    })
                })
            }
        }
    }
}

@Composable
private fun DateButton(value: LocalDate?, onPick: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(onClick = { open = true }) {
        Text(value?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) ?: stringResource(R.string.pick_date))
    }
    if (!open) return
    // The date picker works in UTC midnights.
    val picker = rememberDatePickerState((value ?: LocalDate.now()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
    DatePickerDialog(onDismissRequest = { open = false }, confirmButton = {
        TextButton(onClick = {
            open = false
            picker.selectedDateMillis?.let { onPick(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) }
        }) { Text(stringResource(R.string.confirm)) }
    }) { DatePicker(picker) }
}

@Composable
private fun TimeButton(value: LocalTime?, onPick: (LocalTime) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(onClick = { open = true }) {
        Text(value?.let { timeText(it) } ?: stringResource(R.string.pick_time))
    }
    if (!open) return
    val first = value ?: LocalTime.of(9, 0)
    val picker = rememberTimePickerState(first.hour, first.minute, LocalHour24.current)
    AlertDialog(
        onDismissRequest = { open = false }, text = { TimePicker(picker) },
        confirmButton = {
            TextButton(onClick = { open = false; onPick(LocalTime.of(picker.hour, picker.minute)) }) {
                Text(stringResource(R.string.confirm))
            }
        },
    )
}

@Composable
private fun ReminderField(values: List<Int>, change: (List<Int>) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val options = listOf(0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080) - values.toSet()
    Text(stringResource(R.string.reminders), style = MaterialTheme.typography.labelLarge)
    Text(stringResource(R.string.reminder_hint), style = MaterialTheme.typography.bodySmall)
    for (minutes in values) Row(Modifier.fillMaxWidth(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Text(reminderLabel(minutes), Modifier.weight(1f))
        TextButton(onClick = { change(values - minutes) }) { Text(stringResource(R.string.reminder_remove)) }
    }
    if (values.size < 10 && options.isNotEmpty()) androidx.compose.foundation.layout.Box {
        OutlinedButton(onClick = { expanded = true }) { Text(stringResource(R.string.reminder_add)) }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            for (minutes in options) DropdownMenuItem(text = { Text(reminderLabel(minutes)) }, onClick = {
                expanded = false
                change(values + minutes)
            })
        }
    }
}

@Composable
private fun reminderLabel(minutes: Int) = if (minutes == 0) stringResource(R.string.at_start)
    else stringResource(R.string.before_start, minutes)
