package io.github.wikus12345yt.calvora.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import io.github.wikus12345yt.calvora.data.CalendarInfo
import io.github.wikus12345yt.calvora.data.Conflict
import io.github.wikus12345yt.calvora.data.EventOccurrence
import io.github.wikus12345yt.calvora.data.Todo
import java.io.File
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.TemporalAdjusters
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    @Test fun `alerts are off by default and explain delivery limits`() {
        show()
        rule.onNodeWithText("Alerty").performClick()
        rule.onNodeWithText("Sprawdzanie widocznych kalendarzy", substring = true).assertIsDisplayed()
        org.junit.Assert.assertFalse(model.alerts.enabled)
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

    private fun saveDialog(name: String) = File("build/screens/$name.png").outputStream().use {
        rule.onNode(isDialog()).captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
    }

    private fun openDay() {
        rule.onNodeWithText("Dzień").performClick()
        rule.waitForIdle()
    }

    private fun label(hour: Int) = "Dodaj wydarzenie: ${today.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))}, %02d:00".format(hour)

    @Test fun `day view creates in an empty hour and edits a tapped event`() {
        show()
        openDay()
        rule.onNodeWithText("Urodziny Ani").assertIsDisplayed()
        rule.onNodeWithContentDescription("Aktualna godzina", substring = true).assertExists()
        rule.onNodeWithContentDescription(label(11)).performScrollTo().performClick()
        rule.waitForIdle()
        val draft = model.state.value.editor!!.draft as EventDraft
        assertEquals(today.atTime(11, 0), draft.start)
        rule.runOnIdle { model.closeEditor() }
        openDay()
        rule.onNodeWithText("Spotkanie", substring = true).performScrollTo()
        save("day")
        rule.onNodeWithText("Spotkanie", substring = true).performClick()
        rule.waitForIdle()
        assertEquals("b", (model.state.value.editor!!.draft as EventDraft).original?.id)
    }

    @Test fun `a read-only event does not open the hour below it`() {
        show()
        rule.runOnIdle {
            val state = model.mutable.value
            val mine = state.calendars.getValue("c")
            model.mutable.value = state.copy(calendars = mapOf("c" to mine.copy(readOnly = true), "d" to mine.copy(id = "d")))
        }
        openDay()
        rule.onNodeWithText("Spotkanie", substring = true).performScrollTo().performTouchInput { click() }
        rule.waitForIdle()
        assertNull(model.state.value.editor)
    }

    @Test fun `swipes between days and weeks`() {
        show()
        openDay()
        val middle = today.withDayOfMonth(14)
        rule.runOnIdle { model.mutable.value = model.mutable.value.copy(selected = middle) }
        rule.onNodeWithContentDescription("Następny dzień").assertIsDisplayed()
        rule.onRoot().performTouchInput { swipeLeft() }
        rule.runOnIdle { assertEquals(middle.plusDays(1), model.state.value.selected) }
        rule.onRoot().performTouchInput { swipeRight() }
        rule.runOnIdle { assertEquals(middle, model.state.value.selected) }
        rule.onNodeWithText("Tydzień").performClick()
        rule.onRoot().performTouchInput { swipeLeft() }
        rule.runOnIdle { assertEquals(middle.plusDays(7), model.state.value.selected) }
    }

    @Test fun `week starts on the chosen day and uses the chosen clock`() {
        show()
        rule.onNodeWithContentDescription("Więcej opcji").performClick()
        rule.onNodeWithText("Preferencje").performClick()
        rule.onNodeWithText("Początek tygodnia: Automatycznie").performClick()
        rule.onNodeWithText("niedziela").performClick()
        rule.onNodeWithText("Format godziny: Automatycznie").performClick()
        rule.onNodeWithText("12-godzinny").performClick()
        saveDialog("preferences")
        rule.onNodeWithText("Zamknij").performClick()
        assertEquals(Preferences(weekStart = DayOfWeek.SUNDAY, hour24 = false), model.state.value.prefs)
        rule.onNodeWithText("9:00 AM", substring = true).assertExists()
        rule.onNodeWithText("Tydzień").performClick()
        val sunday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.SUNDAY))
        rule.onNodeWithText(sunday.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)), substring = true).assertIsDisplayed()
        save("week")
    }

    @Test fun `duplicate opens an unsaved copy that can be saved unchanged`() {
        show()
        rule.onNodeWithText("Wizyta u lekarza").performClick()
        rule.onNodeWithText("Duplikuj").performScrollTo().performClick()
        rule.onNodeWithText("Nowe wydarzenie").assertIsDisplayed()
        rule.onNodeWithText("Zapisz").assertIsEnabled()
        val editor = model.state.value.editor!!
        assertEquals(editor.initial, editor.draft)
        assertEquals("Wizyta u lekarza", editor.draft.summary)
        assertTrue(editor.draft.isNew)
    }

    @Test fun `compares conflict versions above an open draft`() {
        show()
        fun ics(title: String, hour: String) = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20270715T${hour}0000Z\nDURATION:PT1H\n" +
            "SUMMARY:$title\nLOCATION:Sala 2\nEND:VEVENT\nEND:VCALENDAR"
        rule.onNodeWithText("Wizyta u lekarza").performClick()
        rule.onNodeWithText("Wizyta u lekarza").performTextReplacement("Dentysta")
        rule.runOnIdle {
            model.mutable.value = model.mutable.value.copy(conflicts = listOf(
                Conflict("other", "c", "X", "Y", "ics1", null, "e"),
                Conflict("d", "c", "Dentysta", "Okulista", ics("Dentysta", "07"), ics("Okulista", "09"), "e")))
        }
        rule.onNodeWithText("Sprawdź konflikty (2)").performClick()
        rule.onNodeWithText("Okulista").assertIsDisplayed()
        rule.onNodeWithText("Tytuł · różnica").assertIsDisplayed()
        rule.onNodeWithText("15 lip 2027, 11:00").assertIsDisplayed()
        saveDialog("compare")
        rule.onNodeWithText("Następny konflikt").performClick()
        rule.onNodeWithText("CalDAV: ta wersja jest niedostępna", substring = true).assertExists()
        rule.onNode(hasText("Anuluj") and hasAnyAncestor(isDialog())).performClick()
        rule.waitForIdle()
        assertEquals("Dentysta", model.state.value.editor!!.draft.summary)
    }

    @Test fun `series rule can be edited only for the whole series and only if supported`() {
        show()
        fun open(rrule: String) = rule.runOnIdle {
            model.openEvent(event("s", "Seria", 0, 9).copy(isRecurring = true, rrule = rrule))
        }
        open("FREQ=DAILY;COUNT=7")
        rule.onNodeWithText("Powtarzaj: Codziennie").performScrollTo().assertHasNoClickAction()
        rule.onNodeWithText("Zmień całą serię").performScrollTo().performClick()
        rule.onNodeWithText("Liczba wystąpień: 7").performScrollTo().assertHasClickAction()
        rule.onNodeWithText("Powtarzaj: Codziennie").performScrollTo().performClick()
        rule.onNodeWithText("Co tydzień").performClick()
        rule.onNodeWithText("Zapisz").performClick()
        rule.onNodeWithText("Zmienić powtarzanie całej serii?", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Powtarzaj: FREQ", substring = true).assertDoesNotExist()
        rule.runOnIdle { model.closeEditor() }
        rule.waitForIdle()
        open("FREQ=MONTHLY;BYDAY=-1FR")
        rule.onNodeWithText("Zmień całą serię").performScrollTo().performClick()
        rule.onNodeWithText("Powtarzaj: FREQ=MONTHLY;BYDAY=-1FR", substring = true).performScrollTo().assertHasNoClickAction()
    }
}
