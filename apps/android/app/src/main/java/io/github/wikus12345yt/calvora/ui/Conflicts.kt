package io.github.wikus12345yt.calvora.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.github.wikus12345yt.calvora.R
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

internal data class IcsTime(val utcMs: Long, val allDay: Boolean)

/** For a task, [end] is its due date. */
internal data class IcsItem(
    val task: Boolean,
    val title: String,
    val location: String,
    val description: String,
    val start: IcsTime?,
    val end: IcsTime?,
    /** Unfolded lines that are not compared one by one, by property or component name. */
    val other: Map<String, List<String>>,
)

private class IcsLine(val name: String, val head: String, val value: String, val raw: String) {
    fun parameter(key: String) =
        Regex(";$key=(\"[^\"]*\"|[^;]*)", RegexOption.IGNORE_CASE).find(head)?.groupValues?.get(1)?.trim('"')
}

private val icsDateTime = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss")
private val icsDuration = Regex("""\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?""")
private val compared = setOf("SUMMARY", "LOCATION", "DESCRIPTION", "DTSTART", "DTEND", "DURATION", "DUE", "RECURRENCE-ID")
private val bookkeeping = setOf("UID", "DTSTAMP", "CREATED", "LAST-MODIFIED", "SEQUENCE")

/**
 * Reads the event or task by RECURRENCE-ID, where the null key is the main item. Returns null for
 * anything uncertain, such as an unknown timezone, so the caller shows the raw data instead.
 */
internal fun parseIcs(ics: String): Map<IcsTime?, IcsItem>? = try {
    val items = mutableMapOf<IcsTime?, IcsItem>()
    val open = mutableListOf<String>()
    var lines = mutableListOf<IcsLine>()
    for (raw in ics.replace("\r\n", "\n").replace(Regex("\n[ \t]"), "").split('\n').filter { it.isNotBlank() }) {
        val line = icsLine(raw)
        val inItem = open.size >= 2 && (open[1] == "VEVENT" || open[1] == "VTODO")
        when (line.name) {
            "BEGIN" -> {
                open += line.value.trim().uppercase()
                require(open[0] == "VCALENDAR")
                if (open.size == 2) lines = mutableListOf()
            }
            "END" -> {
                val name = line.value.trim().uppercase()
                require(open.removeLastOrNull() == name)
                if (inItem && open.size == 1) {
                    val (key, item) = icsItem(name == "VTODO", lines)
                    require(items.put(key, item) == null)
                }
            }
            else -> if (inItem) lines += if (open.size == 2) line else IcsLine(open[2], "", "", raw)
        }
    }
    items.takeIf { open.isEmpty() && null in it }
} catch (_: IllegalArgumentException) {
    null
} catch (_: java.time.DateTimeException) {
    null
} catch (_: ArithmeticException) { // An absurdly long duration.
    null
}

private fun icsLine(raw: String): IcsLine {
    var quoted = false
    val colon = raw.indices.firstOrNull { i ->
        if (raw[i] == '"') quoted = !quoted
        raw[i] == ':' && !quoted
    }
    requireNotNull(colon)
    val head = raw.substring(0, colon)
    return IcsLine(head.substringBefore(';').trim().uppercase(), head, raw.substring(colon + 1), raw)
}

private fun icsItem(task: Boolean, lines: List<IcsLine>): Pair<IcsTime?, IcsItem> {
    val values = lines.filter { it.name in compared }.groupBy { it.name }.mapValues { it.value.single() }
    fun text(name: String): String {
        val line = values[name] ?: return ""
        require(line.parameter("ENCODING") == null)
        return Regex("""\\([\\;,nN])""").replace(line.value) { if (it.groupValues[1] in "nN") "\n" else it.groupValues[1] }
    }
    fun moment(name: String): Pair<ZonedDateTime, Boolean>? = values[name]?.let { icsMoment(it) }
    fun time(moment: Pair<ZonedDateTime, Boolean>?) = moment?.let { IcsTime(it.first.toInstant().toEpochMilli(), it.second) }
    val start = moment("DTSTART")
    require(task || start != null)
    val duration = values["DURATION"]?.let { requireNotNull(icsDuration.matchEntire(it.value.trim())) }
    val end = moment(if (task) "DUE" else "DTEND") ?: when {
        start == null -> null
        duration != null -> duration.groupValues.drop(1).map { it.ifEmpty { "0" }.toLong() }.let { (w, d, h, m, s) ->
            start.first.plusWeeks(w).plusDays(d).plusHours(h).plusMinutes(m).plusSeconds(s) to start.second
        }
        task -> null
        else -> (if (start.second) start.first.plusDays(1) else start.first) to start.second
    }
    val other = lines.filter { it.name !in compared && it.name !in bookkeeping }
        .groupBy({ it.name }, { it.raw }).mapValues { it.value.sorted() }
    return time(moment("RECURRENCE-ID")) to
        IcsItem(task, text("SUMMARY"), text("LOCATION"), text("DESCRIPTION"), time(start), time(end), other)
}

private fun icsMoment(line: IcsLine): Pair<ZonedDateTime, Boolean> {
    val value = line.value.trim()
    if (value.length == 8) {
        return LocalDate.parse(value, DateTimeFormatter.BASIC_ISO_DATE).atStartOfDay(ZoneOffset.UTC) to true
    }
    // A time without a timezone depends on settings that the app does not know.
    val zone = if (value.endsWith('Z')) ZoneOffset.UTC else ZoneId.of(requireNotNull(line.parameter("TZID")))
    return LocalDateTime.parse(value.removeSuffix("Z"), icsDateTime).atZone(zone) to false
}

/** One side is null if only the other version changed this occurrence separately. */
internal data class VersionPair(val occurrence: IcsTime?, val local: IcsItem?, val remote: IcsItem?) {
    val otherDifferences get() = (local?.other.orEmpty().keys + remote?.other.orEmpty().keys)
        .filter { local != null && remote != null && local.other[it] != remote.other[it] }.sorted()
}

/** Returns the parts that differ, or only the main item if nothing does. */
internal fun compareVersions(localIcs: String, remoteIcs: String): List<VersionPair>? {
    val local = parseIcs(localIcs) ?: return null
    val remote = parseIcs(remoteIcs) ?: return null
    if (local.getValue(null).task != remote.getValue(null).task) return null
    val pairs = (local.keys + remote.keys).sortedBy { it?.utcMs ?: Long.MIN_VALUE }
        .map { VersionPair(it, local[it], remote[it]) }
    return pairs.filter { it.local != it.remote }.ifEmpty { pairs.take(1) }
}

/** [first] is the item that should be shown before the others, for example the one being edited. */
@Composable
internal fun ConflictPanel(state: UiState, model: AppViewModel, first: String? = null) {
    if (state.conflicts.isEmpty()) return
    var open by rememberSaveable { mutableStateOf(false) }
    var skipped by rememberSaveable { mutableIntStateOf(0) }
    val conflict = state.conflicts.sortedBy { it.objectId != first }.let { it[skipped % it.size] }
    val pairs = remember(conflict) { conflict.remoteIcs?.let { compareVersions(conflict.localIcs, it) } }
    var choice by remember(conflict) { mutableStateOf<Boolean?>(null) }
    var details by remember(conflict) { mutableStateOf(pairs == null) }
    TextButton(onClick = { open = true }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.conflicts, state.conflicts.size), color = MaterialTheme.colorScheme.error)
    }
    if (!open) return
    fun close() { open = false; choice = null; skipped = 0 }
    AlertDialog(onDismissRequest = ::close, title = { Text(stringResource(R.string.compare)) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (state.conflicts.size > 1) TextButton(onClick = { skipped++ }) { Text(stringResource(R.string.next_conflict)) }
            Text(state.calendars[conflict.calendarId]?.displayName.orEmpty())
            if (pairs == null) {
                Text(stringResource(R.string.local_item, conflict.localSummary ?: stringResource(R.string.untitled)))
                Text(if (conflict.remoteIcs == null) stringResource(R.string.remote_missing)
                    else stringResource(R.string.remote_item, conflict.remoteSummary ?: stringResource(R.string.untitled)))
            } else for (pair in pairs) Versions(pair, state.zone)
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

@Composable
private fun Versions(pair: VersionPair, zone: ZoneId) {
    val (occurrence, local, remote) = pair
    val task = (local ?: remote)!!.task
    if (occurrence != null) Text(stringResource(R.string.occurrence, icsTimeText(occurrence, zone)),
        style = MaterialTheme.typography.titleSmall)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (name in listOf("Calvora", "CalDAV")) Text(name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
    }
    if (local == null || remote == null) Text(
        stringResource(if (local == null) R.string.only_remote else R.string.only_local), style = MaterialTheme.typography.bodySmall)
    val fields = listOf<Pair<Int, (IcsItem) -> Any?>>(
        R.string.title to { it.title }, R.string.starts to { it.start },
        (if (task) R.string.due_label else R.string.ends) to { it.end },
        R.string.location to { it.location }, R.string.description to { it.description },
    )
    for ((label, field) in fields) {
        val values = listOf(local, remote).map { it?.let(field) }
        if (values.all { it == null || it == "" }) continue
        val different = local != null && remote != null && values[0] != values[1]
        Text(stringResource(label) + if (different) " · " + stringResource(R.string.different) else "",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.run { if (different) error else onSurfaceVariant })
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (value in values) Text(
                when (value) {
                    // An all-day event ends before the next midnight, but a task is due on the date itself.
                    is IcsTime -> icsTimeText(value, zone, lastDay = label == R.string.ends)
                    null, "" -> "—"
                    else -> value.toString()
                },
                Modifier.weight(1f).background(if (different) MaterialTheme.colorScheme.errorContainer else Color.Transparent)
                    .padding(4.dp),
                color = if (different) MaterialTheme.colorScheme.onErrorContainer else Color.Unspecified,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
    val others = pair.otherDifferences
    if (others.isNotEmpty()) Text(stringResource(R.string.other_differences, others.joinToString(", ")),
        style = MaterialTheme.typography.bodySmall)
    else if (local == remote) Text(stringResource(R.string.no_differences), style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun icsTimeText(time: IcsTime, zone: ZoneId, lastDay: Boolean = false): String {
    val ms = if (time.allDay && lastDay) time.utcMs - 1 else time.utcMs
    val date = Instant.ofEpochMilli(ms).atZone(if (time.allDay) ZoneOffset.UTC else zone)
        .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    return if (time.allDay) date else "$date, ${timeText(ms, zone)}"
}
