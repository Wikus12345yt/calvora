package io.github.wikus12345yt.calvora.ui
import io.github.wikus12345yt.calvora.R
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

enum class Frequency(val label: Int) {
    DAILY(R.string.daily), WEEKLY(R.string.weekly), BIWEEKLY(R.string.biweekly),
    MONTHLY(R.string.monthly), YEARLY(R.string.yearly)
}

data class RepeatRule(val frequency: Frequency, val count: Int? = 5) {
    init { require(count == null || count in 2..365) }

    fun ical(): String {
        val rule = if (frequency == Frequency.BIWEEKLY) "WEEKLY;INTERVAL=2" else frequency.name
        return "FREQ=$rule" + (count?.let { ";COUNT=$it" } ?: "")
    }

    companion object {
        /** Returns null for a rule that the editor cannot represent without losing something. */
        fun parse(text: String): RepeatRule? {
            val parts = text.uppercase().split(';').map { it.substringBefore('=').trim() to it.substringAfter('=', "").trim() }
            val values = parts.toMap()
            // WKST has no effect without weekday lists.
            if (values.size != parts.size || (values.keys - setOf("FREQ", "INTERVAL", "COUNT", "WKST")).isNotEmpty()) return null
            val rule = values["FREQ"] + (values["INTERVAL"]?.takeIf { it != "1" }?.let { "/$it" } ?: "")
            val frequency = if (rule == "WEEKLY/2") Frequency.BIWEEKLY
                else Frequency.entries.firstOrNull { it.name == rule && it != Frequency.BIWEEKLY }
            val count = values["COUNT"]?.let { it.toIntOrNull()?.takeIf { n -> n in 2..365 } ?: return null }
            return frequency?.let { RepeatRule(it, count) }
        }
    }

    // RFC 5545 skips missing dates rather than moving them to the last day of the month.
    fun preview(first: LocalDate): List<LocalDate> = generateSequence(0L) { it + 1 }.mapNotNull { n ->
        when (frequency) {
            Frequency.DAILY -> first.plusDays(n)
            Frequency.WEEKLY -> first.plusWeeks(n)
            Frequency.BIWEEKLY -> first.plusWeeks(2 * n)
            Frequency.MONTHLY, Frequency.YEARLY -> {
                val month = YearMonth.from(first).plusMonths(if (frequency == Frequency.YEARLY) 12 * n else n)
                if (month.isValidDay(first.dayOfMonth)) month.atDay(first.dayOfMonth) else null
            }
        }
    }.take(minOf(count ?: 3, 3)).toList()
}

@Composable
internal fun RepeatField(draft: EventDraft, change: (RepeatRule?) -> Unit) {
    val rule = draft.repeat
    val names = listOf(stringResource(R.string.no_repeat)) + Frequency.entries.map { stringResource(it.label) }
    Options(stringResource(R.string.repeat_label), names, (rule?.frequency?.ordinal ?: -1) + 1) { index ->
        change(if (index == 0) null else {
            val frequency = Frequency.entries[index - 1]
            rule?.copy(frequency = frequency) ?: RepeatRule(frequency)
        })
    }
    if (rule == null) return
    val counts = (listOf(2, 3, 4, 5, 6, 8, 10, 12, 24, 30, 52, 100, 365) + listOfNotNull(rule.count)).distinct().sorted() + null
    Options(stringResource(R.string.total_count), counts.map { it?.toString() ?: stringResource(R.string.forever_label) },
        counts.indexOf(rule.count)) { change(rule.copy(count = counts[it])) }
    // The editor does not know where an existing series starts.
    if (draft.original?.isRecurring == true) return
    val dates = rule.preview(draft.start.toLocalDate()).joinToString(" · ") {
        it.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    }
    Text(stringResource(R.string.first_dates, dates), style = MaterialTheme.typography.bodySmall)
}

@Composable
internal fun Options(title: String, labels: List<String>, selected: Int, choose: (Int) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { expanded = true }, modifier = Modifier.fillMaxWidth()) {
            Text("$title: ${labels[selected]}")
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            labels.forEachIndexed { index, text ->
                DropdownMenuItem(text = { Text(text) }, onClick = { expanded = false; choose(index) })
            }
        }
    }
}
