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

**Verified locally in Docker:** 272 server unit tests, 143 web unit tests, 9 live integration tests, 43 Chromium E2E tests and 86 Android tests passed. Type checks, production image build and dependency audit passed.

## Remaining

- [ ] Undo deleted tasks and events.
- [ ] Edit this and following occurrences.
- [ ] Copy and paste, calendar groups, task reminders, snooze and notification history.
- [ ] Next occurrence in range for recurring search results.
- [ ] Touch gestures and PWA installation guidance.
