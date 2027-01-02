# Calvora v0.4.0 — Development checklist

Implemented on the development branch and not released. Whether this ships with v0.3.0 or separately is undecided.

## Done

- [x] Agenda: overdue and due tasks, quick completion, scheduling without dragging, navigation by week.
- [x] Tasks: overdue filter, sorting, priority, categories and completion percentage.
- [x] Search: filters, sorting, paging and the operators `calendar:`, `after:`, `type:` and `status:`.
- [x] Recurrence editor: weekdays, positions such as the last Friday, first working day, end by count or date, preview of five dates. Unfamiliar rules stay unchanged.
- [x] Duplicate events and series. Exceptions, status and alarms that Calvora cannot edit are not copied.
- [x] Move events between calendars. The source is deleted only after the copy is confirmed. Meetings with participants are refused.
- [x] Conflicts: side-by-side comparison, deletion on the server, keep both.
- [x] Calendar order, show only one calendar, separate defaults for events and tasks, stored in this browser per account.
- [x] Undo deleted tasks, events and occurrences for a short time. A newer version on the server is never overwritten. Not offered for meetings.
- [x] Edit or delete this and following occurrences. The new series is confirmed before the original is shortened. Series that cannot be split safely are refused.
- [x] Copy and paste events with the keyboard or from the editor.
- [x] Calendar groups, read-only and component labels, stored in this browser per account.
- [x] Task reminders, default reminders, snooze for 5, 10 or 30 minutes and a reminder history. These work only while Calvora is open.
- [x] Recurring search results open the next occurrence, also within a date range.
- [x] Swipe between periods on touch screens and installation guidance.
- [x] Server errors in Polish.

**Verified locally in Docker:** 374 server unit tests, 176 web unit tests, 10 live integration tests, 66 Chromium E2E tests and 86 Android tests passed. Type checks, production image build and dependency audit passed.

## Known limits

- Undo is kept in server memory for two minutes and is lost on restart.
- Pasting needs a keyboard. Calendar groups cannot be reordered.
- Search looks at the first 5,000 dates of a series. Pages sorted by date follow the original start of each series.

## Before release

- [ ] Try swipes, installation and reminders on a real phone, including iOS Safari.
- [ ] Decide whether v0.4 ships with v0.3, then complete the release gates in [TODO_V0_3.md](TODO_V0_3.md).
