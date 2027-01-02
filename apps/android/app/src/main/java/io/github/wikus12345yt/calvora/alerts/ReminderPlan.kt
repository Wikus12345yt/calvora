package io.github.wikus12345yt.calvora.alerts

import io.github.wikus12345yt.calvora.data.EventOccurrence
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID

internal const val GRACE_MS = 15 * 60_000L

// Store only opaque occurrence identifiers and instants, never event text or credentials.
internal fun reminderPlan(events: List<EventOccurrence>, zone: ZoneId, now: Long, expires: Long): Set<String> =
    buildSet {
        for (event in events) {
            if (event.status == "CANCELLED" || event.syncStatus != "synced") continue
            val start = if (event.isAllDay) Instant.ofEpochMilli(event.startUtcMs).atZone(ZoneOffset.UTC)
                .toLocalDate().atStartOfDay(zone).toInstant().toEpochMilli() else event.startUtcMs
            for (minutes in event.reminderMinutes) {
                val at = start - minutes * 60_000L
                if (at <= now - GRACE_MS || at >= expires) continue
                val id = UUID.nameUUIDFromBytes("${event.calendarId}:${event.uid}:${event.recurrenceId ?: event.start}".toByteArray())
                add("$at:$id")
            }
        }
    }

internal fun String.alarmTime() = substringBefore(':').toLong()

internal fun dueReminders(plan: Set<String>, delivered: Set<String>, now: Long): Set<String> =
    plan.filterTo(mutableSetOf()) { it !in delivered && it.alarmTime() in (now - GRACE_MS + 1)..now }
