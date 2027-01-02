package io.github.wikus12345yt.calvora.alerts

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import io.github.wikus12345yt.calvora.data.Account
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Session
import io.github.wikus12345yt.calvora.data.SessionInfo
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36])
class AlertsTest {
    private val app = RuntimeEnvironment.getApplication()
    private val alerts = Alerts(app)
    private val notifications = shadowOf(app.getSystemService(NotificationManager::class.java))
    private val alarmManager = app.getSystemService(AlarmManager::class.java)
    private val now = System.currentTimeMillis()

    // The app initializes WorkManager through its manifest, which Robolectric does not run here.
    @Before fun setUp() = WorkManagerTestInitHelper.initializeTestWorkManager(app)

    private fun event(id: String, startsIn: Long) = EventOccurrence(
        id = id, objectId = id, calendarId = "c", uid = id, syncStatus = "synced", summary = "Private title",
        location = "Private place", isAllDay = false, start = Instant.ofEpochMilli(now + startsIn).toString(),
        startUtcMs = now + startsIn, endUtcMs = now + startsIn + 60_000, isRecurring = false,
        reminderMinutes = listOf(0),
    )

    private fun info(expiresAt: Long) = SessionInfo(
        Session("s", "UTC", "week", expiresAt), Account("a", "https://dav.example.org", "user", now, "ok"),
    )

    private fun replace(vararg events: EventOccurrence, expiresAt: Long = now + 86_400_000) =
        alerts.replace(events.toList(), ZoneOffset.UTC, info(expiresAt))

    // WorkManager schedules alarms of its own.
    private fun alarm() = shadowOf(alarmManager).scheduledAlarms.singleOrNull {
        shadowOf(it.operation).savedIntent.component?.className == ReminderReceiver::class.java.name
    }

    private fun work() = WorkManager.getInstance(app).getWorkInfosForUniqueWork("calendar-sync").get()

    @Test fun `does nothing until enabled`() {
        replace(event("due", -1_000))
        assertEquals(0, notifications.size())
        assertNull(alarm())
    }

    @Test fun `delivers a private reminder once and schedules the next one`() {
        alerts.enable()
        val events = arrayOf(event("due", -1_000), event("next", 3_600_000))
        replace(*events)
        val shown = notifications.allNotifications.single()
        assertEquals(Notification.VISIBILITY_SECRET, shown.visibility)
        assertFalse(shown.extras.toString().contains("Private"))
        assertEquals(now + 3_600_000, alarm()!!.triggerAtMs)
        app.getSystemService(NotificationManager::class.java).cancelAll()
        replace(*events)
        ReminderReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertEquals(0, notifications.size())
    }

    @Test fun `boot restores the alarm and unknown intents are ignored`() {
        alerts.enable()
        replace(event("next", 3_600_000))
        alarmManager.cancel(alarm()!!.operation!!)
        ReminderReceiver().onReceive(app, Intent("unknown"))
        assertNull(alarm())
        ReminderReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertNotNull(alarm())
    }

    @Test fun `deleted events no longer have an alarm`() {
        alerts.enable()
        replace(event("next", 3_600_000))
        replace()
        // Only the session expiry check remains.
        assertEquals(now + 86_400_000, alarm()!!.triggerAtMs)
    }

    @Test fun `clear removes notifications, alarm, plan and background work`() {
        alerts.enable()
        assertEquals(WorkInfo.State.ENQUEUED, work().single().state)
        replace(event("due", -1_000), event("next", 3_600_000))
        alerts.clear()
        assertFalse(alerts.enabled)
        assertTrue(alerts.prefs.all.isEmpty())
        assertEquals(0, notifications.size())
        assertNull(alarm())
        assertTrue(work().all { it.state == WorkInfo.State.CANCELLED })
    }

    @Test fun `expired session turns alerts off`() {
        alerts.enable()
        replace(event("due", -1_000), expiresAt = now - 1)
        assertFalse(alerts.enabled)
        assertEquals(0, notifications.size())
    }

    @Test fun `blocked notifications prevent enabling and stay pending`() {
        notifications.setNotificationsEnabled(false)
        alerts.enable()
        assertFalse(alerts.enabled)
        notifications.setNotificationsEnabled(true)
        alerts.enable()
        notifications.setNotificationsEnabled(false)
        replace(event("due", -1_000))
        assertEquals(0, notifications.size())
        notifications.setNotificationsEnabled(true)
        alerts.dispatch()
        assertEquals(1, notifications.size())
    }

    @Test fun `background sync without a session turns alerts off`() {
        alerts.enable()
        val result = runBlocking { TestListenableWorkerBuilder<SyncWorker>(app).build().doWork() }
        assertEquals(ListenableWorker.Result.success(), result)
        assertFalse(alerts.enabled)
    }
}
