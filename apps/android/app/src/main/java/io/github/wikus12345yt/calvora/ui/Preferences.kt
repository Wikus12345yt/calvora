package io.github.wikus12345yt.calvora.ui

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import io.github.wikus12345yt.calvora.R
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.time.temporal.WeekFields

/** Null means automatic: the first visible calendar, or the setting of the phone. */
data class Preferences(
    val eventCalendar: String? = null,
    val taskCalendar: String? = null,
    val weekStart: DayOfWeek? = null,
    val hour24: Boolean? = null,
)

/** Kept on this device only, for one account at a time. */
internal class PreferenceStore(context: Context) {
    private val prefs = context.getSharedPreferences("preferences", Context.MODE_PRIVATE)

    fun load(owner: String): Preferences {
        if (prefs.getString("owner", null) != owner) prefs.edit { clear().putString("owner", owner) }
        return Preferences(
            prefs.getString("events", null), prefs.getString("tasks", null),
            prefs.getInt("week", 0).takeIf { it in 1..7 }?.let(DayOfWeek::of),
            if (prefs.contains("hour24")) prefs.getBoolean("hour24", true) else null,
        )
    }

    fun save(value: Preferences) = prefs.edit {
        putString("events", value.eventCalendar)
        putString("tasks", value.taskCalendar)
        putInt("week", value.weekStart?.value ?: 0)
        if (value.hour24 == null) remove("hour24") else putBoolean("hour24", value.hour24)
    }
}

internal val LocalHour24 = staticCompositionLocalOf { true }

@Composable
internal fun timeText(time: LocalTime): String =
    time.format(DateTimeFormatter.ofPattern(if (LocalHour24.current) "HH:mm" else "h:mm a"))

@Composable
internal fun timeText(utcMs: Long, zone: ZoneId): String = timeText(Instant.ofEpochMilli(utcMs).atZone(zone).toLocalTime())

@Composable
internal fun hourText(time: LocalTime): String =
    if (LocalHour24.current) timeText(time) else time.format(DateTimeFormatter.ofPattern("h a"))

@Composable
internal fun firstDay(state: UiState): DayOfWeek {
    val locale = LocalConfiguration.current.locales[0]
    return state.prefs.weekStart
        ?: if (locale.language == "pl" && locale.country.isEmpty()) DayOfWeek.MONDAY else WeekFields.of(locale).firstDayOfWeek
}

@Composable
internal fun PreferencesDialog(state: UiState, model: AppViewModel, close: () -> Unit) {
    val prefs = state.prefs
    val auto = stringResource(R.string.automatic)
    val locale = LocalConfiguration.current.locales[0]
    AlertDialog(onDismissRequest = close, title = { Text(stringResource(R.string.preferences)) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (task in listOf(false, true)) {
                val calendars = writableCalendars(state, task)
                val chosen = if (task) prefs.taskCalendar else prefs.eventCalendar
                Options(stringResource(if (task) R.string.default_tasks else R.string.default_events),
                    listOf(auto) + calendars.map { it.displayName }, calendars.indexOfFirst { it.id == chosen } + 1) {
                    val id = calendars.getOrNull(it - 1)?.id
                    model.setPreferences(if (task) prefs.copy(taskCalendar = id) else prefs.copy(eventCalendar = id))
                }
            }
            val days = listOf(DayOfWeek.MONDAY, DayOfWeek.SATURDAY, DayOfWeek.SUNDAY)
            Options(stringResource(R.string.week_start),
                listOf(auto) + days.map { it.getDisplayName(TextStyle.FULL_STANDALONE, locale) }, days.indexOf(prefs.weekStart) + 1) {
                model.setPreferences(prefs.copy(weekStart = days.getOrNull(it - 1)))
            }
            val clocks = listOf(null, true, false)
            Options(stringResource(R.string.time_format),
                listOf(auto, stringResource(R.string.hours_24), stringResource(R.string.hours_12)), clocks.indexOf(prefs.hour24)) {
                model.setPreferences(prefs.copy(hour24 = clocks[it]))
            }
            Text(stringResource(R.string.preferences_hint), style = MaterialTheme.typography.bodySmall)
        }
    }, confirmButton = { TextButton(onClick = close) { Text(stringResource(R.string.dismiss)) } })
}

@Composable
internal fun CalendarsDialog(state: UiState, model: AppViewModel, close: () -> Unit) =
    AlertDialog(onDismissRequest = close, title = { Text(stringResource(R.string.calendars)) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(stringResource(R.string.calendars_hint), style = MaterialTheme.typography.bodySmall)
            ErrorText(state, model)
            for (calendar in state.calendars.values.filter { it.supportsVevent }) Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(calendar.visible, enabled = !state.busy,
                    role = Role.Checkbox) { model.setVisible(calendar, it) },
                horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(calendar.visible, onCheckedChange = null, enabled = !state.busy)
                Box(Modifier.size(10.dp).background(calendarColor(calendar.color), CircleShape))
                Text(calendar.displayName, Modifier.weight(1f))
            }
        }
    }, confirmButton = { TextButton(onClick = close) { Text(stringResource(R.string.dismiss)) } })
