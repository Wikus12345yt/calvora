package io.github.wikus12345yt.calvora.ui
import io.github.wikus12345yt.calvora.R
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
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
    val first = firstDay(state)
    val full = DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL).withLocale(locale)
    val days = remember(state.monthDays) { state.monthDays.associateBy { it.date } }
    val selectedEvents = days[day]?.events.orEmpty()
    val colors = MaterialTheme.colorScheme
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item {
            StepHeader(day.format(DateTimeFormatter.ofPattern("LLLL yyyy", locale)), R.string.prev_month, R.string.next_month,
                !state.busy, { model.selectDate(day.plusMonths(it)) })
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
