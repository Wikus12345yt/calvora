package io.github.wikus12345yt.calvora.alerts

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.edit
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.github.wikus12345yt.calvora.MainActivity
import io.github.wikus12345yt.calvora.R
import io.github.wikus12345yt.calvora.data.ApiException
import io.github.wikus12345yt.calvora.data.CalvoraApi
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.SessionInfo
import io.github.wikus12345yt.calvora.data.SessionStore
import io.github.wikus12345yt.calvora.data.parseServerUrl
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private const val DELIVER = "io.github.wikus12345yt.calvora.DELIVER"
private const val CHANNEL = "calendar"
private const val WORK = "calendar-sync"
internal val requestLock = Mutex()

internal class Alerts(private val context: Context) {
    val prefs = context.getSharedPreferences("alerts", Context.MODE_PRIVATE)
    val enabled get() = prefs.getBoolean("enabled", false)
    private val notifications get() = context.getSystemService(NotificationManager::class.java)!!
    private val alarms get() = context.getSystemService(AlarmManager::class.java)!!
    private val alarm get() = PendingIntent.getBroadcast(context, 0,
        Intent(context, ReminderReceiver::class.java).setAction(DELIVER), PendingIntent.FLAG_IMMUTABLE)

    fun createChannel() {
        notifications.createNotificationChannel(NotificationChannel(CHANNEL,
            context.getString(R.string.alerts), NotificationManager.IMPORTANCE_DEFAULT).apply {
            lockscreenVisibility = Notification.VISIBILITY_SECRET
        })
    }

    fun allowed() = notifications.areNotificationsEnabled() &&
        notifications.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    fun enable() {
        createChannel()
        if (!allowed()) return
        prefs.edit { putBoolean("enabled", true) }
        val work = PeriodicWorkRequestBuilder<SyncWorker>(30, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, work)
    }

    fun clear(): Unit = synchronized(guard) {
        if (enabled) {
            prefs.edit { this.clear() }
            alarms.cancel(alarm)
            notifications.cancelAll()
            WorkManager.getInstance(context).cancelUniqueWork(WORK)
        }
    }

    fun replace(events: List<EventOccurrence>, zone: ZoneId, info: SessionInfo) {
        if (!enabled) return
        val plan = reminderPlan(events, zone, System.currentTimeMillis(), info.session.expiresAt)
        synchronized(guard) {
            if (!enabled) return
            prefs.edit {
                putStringSet("plan", plan)
                putLong("expires", info.session.expiresAt)
                putLong("last", info.account.lastSyncAt ?: 0)
                putBoolean("error", info.account.lastSyncStatus == "error")
            }
            dispatch()
        }
    }

    // One inexact RTC alarm for the next batch. Rebuild it on boot and clock changes.
    fun dispatch() = synchronized(guard) {
        if (!enabled) return@synchronized
        val now = System.currentTimeMillis()
        val expires = prefs.getLong("expires", 0)
        if (expires <= now) {
            clear()
            return@synchronized
        }
        val plan = prefs.getStringSet("plan", emptySet()).orEmpty()
        val delivered = prefs.getStringSet("delivered", emptySet()).orEmpty()
            .filterTo(mutableSetOf()) { it.alarmTime() > now - GRACE_MS }
        if (allowed()) {
            for (key in dueReminders(plan, delivered, now)) {
                val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java),
                    PendingIntent.FLAG_IMMUTABLE)
                val notification = Notification.Builder(context, CHANNEL)
                    .setSmallIcon(android.R.drawable.ic_popup_reminder)
                    .setVisibility(Notification.VISIBILITY_SECRET)
                    .setContentTitle(context.getString(R.string.app_name))
                    .setContentText(context.getString(R.string.event_alert))
                    .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).build()
                try {
                    notifications.notify(key, 1, notification)
                    delivered.add(key)
                } catch (_: SecurityException) { break } // Permission changed while delivering.
            }
        }
        prefs.edit { putStringSet("delivered", delivered) }
        val next = plan.asSequence().map { it.alarmTime() }.filter { it > now }.minOrNull() ?: expires
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, minOf(next, expires), alarm)
    }

    private companion object { val guard = Any() }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            DELIVER, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_MY_PACKAGE_REPLACED -> Alerts(context).dispatch()
        }
    }
}

class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = requestLock.withLock {
        val alerts = Alerts(applicationContext)
        if (!alerts.enabled) return@withLock Result.success()
        val store = SessionStore(applicationContext)
        val server = store.server?.let(::parseServerUrl)
        if (server == null || store.token == null) {
            alerts.clear()
            return@withLock Result.success()
        }
        try {
            val client = CalvoraApi(server, store)
            client.sync()
            val info = client.session()
            val zone = try {
                ZoneId.of(info.session.userTimezone)
            } catch (_: java.time.DateTimeException) {
                ZoneId.systemDefault()
            }
            val today = LocalDate.now(zone)
            val visible = client.calendars().filter { it.visible }.map { it.id }.toSet()
            val events = client.events(today.minusDays(1).atStartOfDay(zone).toInstant().toString(),
                today.plusDays(61).atStartOfDay(zone).toInstant().toString(), zone.id)
            alerts.replace(events.filter { it.calendarId in visible }, zone, info)
            Result.success()
        } catch (e: IOException) {
            if (e is ApiException && e.isSessionExpired) {
                store.token = null
                alerts.clear()
                Result.success()
            } else {
                if (alerts.enabled) alerts.prefs.edit { putBoolean("error", true) }
                Result.retry()
            }
        }
    }
}
