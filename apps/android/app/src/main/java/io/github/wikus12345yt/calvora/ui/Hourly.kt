package io.github.wikus12345yt.calvora.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wikus12345yt.calvora.R
import io.github.wikus12345yt.calvora.data.EventOccurrence
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.TemporalAdjusters
import java.time.zone.ZoneOffsetTransition
import kotlin.math.abs
import kotlinx.coroutines.delay

private const val DAY_MINUTES = 1440
/** Shorter events are drawn this tall, so they stay readable and do not cover each other. */
private const val MIN_MINUTES = 30
private val GUTTER = 48.dp
private val Int.minutes: Dp get() = (this * 56f / 60).dp

internal data class HourRow(val top: Int, val height: Int, val time: LocalTime, val repeated: Boolean = false)

/**
 * A wall-clock scale in minutes, shared by all shown days. When clocks go back on one of them, the
 * repeated time gets its own row. The other days leave that row empty.
 */
internal class HourAxis(days: List<LocalDate>, private val zone: ZoneId) {
    private val overlap: ZoneOffsetTransition? =
        generateSequence(zone.rules.nextTransition(days.first().minusDays(1).atStartOfDay(zone).toInstant())) {
            zone.rules.nextTransition(it.instant)
        }.takeWhile { it.dateTimeAfter.toLocalDate() <= days.last() }
            .firstOrNull { it.isOverlap && it.dateTimeAfter.toLocalDate() in days }
    private val extra = overlap?.let { -it.duration.toMinutes().toInt() } ?: 0
    private val extraTop = overlap?.let {
        Duration.between(it.dateTimeAfter.toLocalDate().atStartOfDay(), it.dateTimeBefore).toMinutes().toInt()
    } ?: DAY_MINUTES
    val length = DAY_MINUTES + extra
    val rows = buildList {
        repeat(24) { add(HourRow(shifted(it * 60), 60, LocalTime.of(it, 0))) }
        overlap?.let { add(HourRow(extraTop, extra, it.dateTimeAfter.toLocalTime(), repeated = true)) }
    }.sortedBy { it.top }

    private fun shifted(minutes: Int) = if (minutes >= extraTop) minutes + extra else minutes

    fun position(utcMs: Long, day: LocalDate): Int {
        if (utcMs < day.atStartOfDay(zone).toInstant().toEpochMilli()) return 0
        if (utcMs >= day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()) return length
        val local = Instant.ofEpochMilli(utcMs).atZone(zone).toLocalDateTime()
        val minutes = Duration.between(day.atStartOfDay(), local).toMinutes().toInt()
        if (overlap?.dateTimeAfter?.toLocalDate() != day) return shifted(minutes)
        return if (utcMs >= overlap.instant.toEpochMilli()) minutes + extra else minutes
    }

    /** Null if this hour does not exist on that day. */
    fun start(row: HourRow, day: LocalDate): ZonedDateTime? =
        if (row.repeated) overlap?.takeIf { it.dateTimeAfter.toLocalDate() == day }?.instant?.atZone(zone)
        else day.atTime(row.time).atZone(zone).takeIf { it.hour == row.time.hour }
}

internal data class PlacedEvent(val event: EventOccurrence, val top: Int, val bottom: Int, val column: Int, val columns: Int)

/** Puts overlapping timed events side by side. */
internal fun placeEvents(events: List<EventOccurrence>, day: LocalDate, axis: HourAxis): List<PlacedEvent> {
    val spans = events.filter { !it.isAllDay }.map {
        val top = minOf(axis.position(it.startUtcMs, day), axis.length - MIN_MINUTES)
        PlacedEvent(it, top, maxOf(axis.position(it.endUtcMs, day), top + MIN_MINUTES), 0, 1)
    }.sortedWith(compareBy({ it.top }, { -it.bottom }))
    val placed = mutableListOf<PlacedEvent>()
    val group = mutableListOf<PlacedEvent>()
    val ends = mutableListOf<Int>() // The last bottom edge in each column of the group.
    fun flush() {
        group.mapTo(placed) { it.copy(columns = ends.size) }
        group.clear()
        ends.clear()
    }
    for (span in spans) {
        if (ends.all { it <= span.top }) flush()
        val column = ends.indexOfFirst { it <= span.top }.takeIf { it >= 0 } ?: ends.size.also { ends += 0 }
        ends[column] = span.bottom
        group += span.copy(column = column)
    }
    flush()
    return placed
}

/** One day, or the week around it. */
@Composable
internal fun HourlyScreen(state: UiState, model: AppViewModel, week: Boolean, openDay: (LocalDate) -> Unit) {
    val selected = state.selected ?: return
    val locale = LocalConfiguration.current.locales[0]
    val first = if (week) selected.with(TemporalAdjusters.previousOrSame(firstDay(state))) else selected
    val dates = remember(first, week) { List(if (week) 7 else 1) { first.plusDays(it.toLong()) } }
    val axis = remember(dates, state.zone) { HourAxis(dates, state.zone) }
    val events = remember(state.monthDays) { state.monthDays.associate { it.date to it.events } }
    val now by produceState(Instant.now()) {
        while (true) {
            delay(60_000 - System.currentTimeMillis() % 60_000)
            value = Instant.now()
        }
    }
    val today = now.atZone(state.zone).toLocalDate()
    val medium = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale)
    fun move(step: Long) = model.selectDate(if (week) selected.plusWeeks(step) else selected.plusDays(step))

    val density = LocalDensity.current
    var drag by remember { mutableFloatStateOf(0f) }
    val scroll = rememberScrollState(with(density) {
        val hour = if (today in dates) now.atZone(state.zone).hour - 1 else 7
        (hour.coerceAtLeast(0) * 60).minutes.roundToPx()
    })
    Column(Modifier.fillMaxSize().clipToBounds().draggable(
        rememberDraggableState { drag += it }, Orientation.Horizontal, enabled = !state.busy,
        onDragStopped = {
            if (abs(drag) > with(density) { 56.dp.toPx() }) move(if (drag < 0) 1 else -1)
            drag = 0f
        },
    )) {
        StepHeader(
            if (week) "${first.format(medium)} – ${dates.last().format(medium)}"
            else first.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL).withLocale(locale)),
            if (week) R.string.prev_week else R.string.prev_day,
            if (week) R.string.next_week else R.string.next_day, !state.busy, ::move,
        ) {
            TextButton(onClick = { model.selectDate(today) }, enabled = !state.busy) { Text(stringResource(R.string.go_today)) }
        }
        Column(Modifier.weight(1f).graphicsLayer { translationX = drag }) {
            if (week) Row(Modifier.padding(start = GUTTER)) {
                for (date in dates) Text(
                    date.dayOfWeek.getDisplayName(TextStyle.SHORT, locale) + "\n" + date.dayOfMonth,
                    Modifier.weight(1f).heightIn(min = 48.dp)
                        .background(if (date == selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
                            MaterialTheme.shapes.small)
                        .clickable(enabled = !state.busy) { openDay(date) }.wrapContentHeight(),
                    color = MaterialTheme.colorScheme.run { if (date == today) primary else onSurface },
                    textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall,
                )
            }
            AllDayRow(dates.map { date -> events[date].orEmpty().filter { it.isAllDay } }, state, model)
            HorizontalDivider()
            Row(Modifier.fillMaxSize().verticalScroll(scroll).padding(bottom = 88.dp)) {
                Box(Modifier.width(GUTTER).height(axis.length.minutes)) {
                    for (row in axis.rows) Text(hourText(row.time), Modifier.offset(y = row.top.minutes).padding(start = 4.dp),
                        style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                for (date in dates) DayColumn(date, events[date].orEmpty(), axis, now.takeIf { date == today },
                    state, model, Modifier.weight(1f), details = !week)
            }
        }
    }
}

@Composable
internal fun StepHeader(
    title: String, previous: Int, next: Int, enabled: Boolean, step: (Long) -> Unit, action: @Composable () -> Unit = {},
) = Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
    for (delta in listOf(-1L, 1L)) {
        val label = stringResource(if (delta < 0) previous else next)
        IconButton(onClick = { step(delta) }, enabled = enabled,
            modifier = Modifier.semantics { contentDescription = label }) {
            Text(if (delta < 0) "‹" else "›", style = MaterialTheme.typography.headlineMedium)
        }
        if (delta < 0) Text(title, Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium)
    }
    action()
}

@Composable
private fun AllDayRow(days: List<List<EventOccurrence>>, state: UiState, model: AppViewModel) {
    if (days.all { it.isEmpty() }) return
    Row(Modifier.fillMaxWidth().heightIn(max = 112.dp).verticalScroll(rememberScrollState()).padding(vertical = 2.dp)) {
        Text(stringResource(R.string.all_day), Modifier.width(GUTTER).padding(start = 4.dp),
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        for (events in days) Column(Modifier.weight(1f)) {
            for (event in events) EventBlock(event, state, model, Modifier.fillMaxWidth().heightIn(min = 28.dp),
                stringResource(R.string.all_day))
        }
    }
}

@Composable
private fun DayColumn(
    day: LocalDate, events: List<EventOccurrence>, axis: HourAxis, now: Instant?,
    state: UiState, model: AppViewModel, modifier: Modifier, details: Boolean,
) = BoxWithConstraints(modifier.height(axis.length.minutes).padding(start = 1.dp)) {
    val placed = remember(events, day, axis) { placeEvents(events, day, axis) }
    val canCreate = !state.busy && writableCalendars(state, false).isNotEmpty()
    val date = day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    for (row in axis.rows) {
        val start = axis.start(row, day)
        val base = Modifier.offset(y = row.top.minutes).fillMaxWidth().height(row.height.minutes).padding(top = 1.dp)
            .background(MaterialTheme.colorScheme.run { if (start == null) surfaceVariant else surfaceContainerLow })
        if (start == null) Box(base) else {
            val label = stringResource(R.string.add_at, date, timeText(row.time))
            Box(base.clickable(enabled = canCreate) { model.newDraft(false, at = start) }
                .semantics { contentDescription = label })
        }
    }
    for (place in placed) {
        val width = maxWidth / place.columns
        val times = timeText(place.event.startUtcMs, state.zone) + "–" + timeText(place.event.endUtcMs, state.zone)
        EventBlock(place.event, state, model,
            Modifier.offset(width * place.column, place.top.minutes).size(width, (place.bottom - place.top).minutes),
            times, details)
    }
    if (now != null) {
        val label = stringResource(R.string.now_line, timeText(now.toEpochMilli(), state.zone))
        Box(Modifier.offset(y = axis.position(now.toEpochMilli(), day).minutes).fillMaxWidth().height(2.dp)
            .background(MaterialTheme.colorScheme.error).semantics { contentDescription = label })
    }
}

@Composable
private fun EventBlock(
    event: EventOccurrence, state: UiState, model: AppViewModel, modifier: Modifier, times: String, details: Boolean = false,
) {
    val color = calendarColor(state.calendars[event.calendarId]?.color)
    val title = event.summary.ifBlank { stringResource(R.string.untitled) }
    val place = event.location?.takeIf { it.isNotBlank() }
    Box(modifier.padding(1.dp).background(color, MaterialTheme.shapes.extraSmall)
        .pointerInput(Unit) { } // A tap on a read-only event must not reach the empty hour below it.
        .clickable(enabled = !state.busy && canEdit(state, event)) { model.openEvent(event) }
        .semantics { contentDescription = listOfNotNull(title, times, place).joinToString(", ") }
        .clipToBounds().padding(horizontal = 3.dp, vertical = 1.dp)) {
        Text(if (details) listOfNotNull(title, times, place).joinToString("\n") else title,
            color = if (color.luminance() > 0.35f) Color.Black else Color.White, style = MaterialTheme.typography.labelSmall)
    }
}
