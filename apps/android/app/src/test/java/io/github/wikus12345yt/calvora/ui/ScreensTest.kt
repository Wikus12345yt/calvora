package io.github.wikus12345yt.calvora.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import io.github.wikus12345yt.calvora.data.CalendarInfo
import io.github.wikus12345yt.calvora.data.Conflict
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "pl-w360dp-h740dp-xhdpi")
class ScreensTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val zone = ZoneId.of("Europe/Warsaw")
    private val today = LocalDate.now(zone)
    private val model by lazy { AppViewModel(RuntimeEnvironment.getApplication()) }

    private fun event(id: String, title: String, day: Long, hour: Int, allDay: Boolean = false): EventOccurrence {
        val date = today.plusDays(day)
        val start = if (allDay) date.atStartOfDay(ZoneOffset.UTC).toInstant() else date.atTime(hour, 0).atZone(zone).toInstant()
        return EventOccurrence(
            id = id, objectId = id, calendarId = "c", uid = id, syncStatus = "synced", summary = title,
            location = if (allDay) null else "Sala 2", isAllDay = allDay, start = start.toString(),
            startUtcMs = start.toEpochMilli(), endUtcMs = start.toEpochMilli() + if (allDay) 86_400_000 else 3_600_000,
            isRecurring = false,
        )
    }

    private fun todo(id: String, title: String, day: Long, status: String = "NEEDS-ACTION") = Todo(
        id = id, objectId = id, calendarId = "c", uid = id, syncStatus = "synced", summary = title, status = status,
        dueAtUtc = today.plusDays(day).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(), dueIsAllDay = true,
        estimatedMinutes = 30,
    )

    private fun show(signedIn: Boolean = true) {
        if (signedIn) {
            val events = listOf(
                event("a", "Urodziny Ani", 0, 0, allDay = true),
                event("b", "Spotkanie zespołu z bardzo długim tytułem, który nie mieści się w jednym wierszu", 0, 9),
                event("d", "Wizyta u lekarza", 1, 15),
            )
            model.mutable.value = UiState(
                signedIn = true, loaded = true, zone = zone,
                calendars = mapOf("c" to CalendarInfo("c", "Praca", "#16a34a", true, true, false, true)),
                selected = today, monthDays = agendaDays(events, zone, today),
                days = agendaDays(events, zone, today),
                todos = listOf(todo("x", "Zapłacić rachunek", -2), todo("y", "Zakupy", 3), todo("z", "Gotowe", 0, "COMPLETED")),
            )
        }
        rule.setContent {
            CalvoraTheme { CalvoraApp(model) }
        }
    }

    private fun save(name: String) {
        rule.waitForIdle()
        rule.runOnUiThread {
            val view = rule.activity.window.decorView
            val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(bitmap))
            File("build/screens").apply { mkdirs() }.resolve("$name.png").outputStream()
                .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test fun `connect needs every field`() {
        show(signedIn = false)
        rule.onNodeWithText("Połącz").assertIsNotEnabled()
        save("connect")
    }

    @Test fun `shows agenda and tasks`() {
        show()
        rule.onNodeWithText("Urodziny Ani").assertIsDisplayed()
        save("agenda")
        rule.onNodeWithText("Zadania").performClick()
        rule.onNodeWithText("Zapłacić rachunek").assertIsDisplayed()
        save("tasks")
    }

    @Test @Config(qualifiers = "pl-w360dp-h740dp-night-xhdpi") fun `shows the agenda in dark mode`() {
        show()
        save("agenda-dark")
    }

    @Test fun `asks before discarding an edited event`() {
        show()
        rule.onNodeWithText("Wizyta u lekarza").performClick()
        rule.onNodeWithText("Zapisz").assertIsNotEnabled()
        save("editor")
        rule.onNodeWithText("Wizyta u lekarza").performTextReplacement("Dentysta")
        rule.onNodeWithText("Zapisz").assertIsEnabled()
        rule.onNodeWithText("Anuluj").performClick()
        rule.onNodeWithText("Odrzucić niezapisane zmiany?").assertIsDisplayed()
        assertNotNull(model.state.value.editor)
        rule.onNodeWithText("OK").performClick()
        rule.waitForIdle()
        assertNull(model.state.value.editor)
    }

    @Test fun `closes an unchanged task without asking`() {
        show()
        rule.onNodeWithText("Zadania").performClick()
        rule.onNodeWithText("Nowe zadanie").performClick()
        save("new-task")
        rule.onNodeWithText("Anuluj").performClick()
        rule.waitForIdle()
        assertNull(model.state.value.editor)
    }

    @Test fun `month shows selected events and creates on tapped day`() {
        show()
        rule.onNodeWithText("Miesiąc").performClick()
        rule.onNodeWithText("Urodziny Ani").assertExists()
        save("month")
        rule.onNodeWithText("17").performClick()
        rule.onNodeWithText("Nowe wydarzenie").performClick()
        rule.waitForIdle()
        val draft = model.state.value.editor!!.draft as EventDraft
        org.junit.Assert.assertEquals(today.withDayOfMonth(17), draft.start.toLocalDate())
    }

    @Test fun `conflict choice requires confirmation and can be cancelled`() {
        show()
        rule.runOnIdle {
            model.mutable.value = model.mutable.value.copy(conflicts = listOf(
                Conflict("a", "c", "Local", "Remote", "ics1", "ics2", "e")))
        }
        rule.onNodeWithText("Sprawdź konflikty (1)").performClick()
        rule.onNodeWithText("CalDAV: Remote").assertIsDisplayed()
        rule.onNodeWithText("Zachowaj wersję Calvory").performClick()
        rule.onNodeWithText("OK").assertIsDisplayed()
        rule.onNodeWithText("Anuluj").performClick()
        rule.onNodeWithText("Sprawdź konflikty (1)").assertIsDisplayed()
    }

    @Test fun `create and reset a repeating event in Polish`() {
        show()
        rule.onNodeWithText("Nowe wydarzenie").performClick()
        rule.onNodeWithText("Powtarzaj: Nigdy").performScrollTo().performClick()
        rule.onNodeWithText("Co dwa tygodnie").performClick()
        rule.onNodeWithText("Liczba wystąpień: 5").performScrollTo().performClick()
        rule.onNodeWithText("3").performClick()
        rule.onNodeWithText("Pierwsze daty:", substring = true).performScrollTo().assertIsDisplayed()
        save("repeat")
        fun draft() = model.state.value.editor!!.draft as EventDraft
        org.junit.Assert.assertEquals("FREQ=WEEKLY;INTERVAL=2;COUNT=3", draft().repeat?.ical())
        rule.onNodeWithText("Powtarzaj: Co dwa tygodnie").performClick()
        rule.onNodeWithText("Nigdy").performClick()
        rule.waitForIdle()
        assertNull(draft().repeat)
    }
}
