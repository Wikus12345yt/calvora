# Changelog

All notable changes to Calvora are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2027-01-02

Includes the work planned for v0.3.0, which was not released separately. There are no database migrations. Android is a development preview with its own version numbers and is not part of the Docker image.

### Added
- Create CalDAV calendars for events and tasks from the desktop sidebar or mobile drawer (`POST /api/calendars`, `MKCALENDAR`).
- Rename writable calendars in place (`PATCH /api/calendars/:id`, `PROPPATCH`) without changing their URLs, events, tasks, local colors or visibility.
- Download a saved event, a full recurring series or a calendar of events and tasks as `.ics`. Calendar exports preserve component properties, alarms and recurrence exceptions, deduplicate identical timezone definitions, and reject unresolved conflicts and incompatible timezone definitions.
- Validate names on the client and server, check individual WebDAV property statuses, and retain drafts when the server refuses a change.
- Serialize calendar creation and renaming with account discovery to prevent stale synchronization results from undoing confirmed changes.
- Preview and import `.ics` events, recurring series and tasks into a writable calendar. Existing UIDs are skipped. The result distinguishes confirmed, rejected, unconfirmed and unsent items.
- Add and remove event reminders, for one occurrence or a whole series. Alarms that Calvora cannot edit, such as email, audio and repeating alarms, stay unchanged in the calendar file.
- Opt in to browser notifications for event reminders. They are off by default, apply to visible calendars in the current browser, need HTTPS (or localhost) and work only while Calvora is open.
- Choose Monday, Saturday or Sunday as the first day of the week, and 12-hour or 24-hour time. Both settings are saved in the current browser. Date and time inputs in the event editor still follow the browser language.
- Drag events to another day in Month view. The local start time and duration stay the same across clock changes, and moving a repeating event changes only that occurrence.
- Install Calvora as an app from supported browsers, with its own icon and window. Installation needs HTTPS (or localhost). There is no offline mode: Calvora does not store calendar responses for offline use.
- Use Calvora in English or Polish. The first visit follows the browser language, and the choice is saved in this browser. Most server errors are translated; a few detailed ones remain in English.
- Set a due date and an optional due time for a task. Without a time, the deadline is saved as an all-day date.
- Agenda view in the web app: 14 days of events grouped by day (`A`). It is not saved as the default view.
- Bottom navigation on phones for calendars, search, tasks and new events.
- Native Android app (development preview, `apps/android`) written in Kotlin with Jetpack Compose. It connects to a Calvora server over HTTPS, shows an agenda, month and tasks, and creates, edits and deletes events and tasks. Create recurring events with a date preview, compare and resolve sync conflicts and edit CalDAV reminders.
- Android dev.4: opt in to local event reminders and background sync about every 30 minutes. Notifications contain no event details and are hidden on the lock screen. Signing out, an expired session or connecting another account turns them off. Android may delay or skip reminders to save power.
- Agenda also lists overdue and due tasks, with quick completion and scheduling without dragging, and moves by a week.
- Filter overdue tasks, sort tasks, and edit priority, categories and completion percentage.
- Filter search by calendar, type, status and date, sort by relevance or date and load more than 30 results. Type `calendar:`, `after:`, `type:` or `status:` in the search box.
- Build recurrence rules with weekdays, positions such as the last Friday or the first working day, and an end date. Preview the first five dates. Rules the form cannot show stay unchanged.
- Duplicate an event or a series, and move events to another calendar. The original is deleted only after the copy is confirmed. Meetings with participants cannot be moved.
- Compare conflicting versions side by side, keep both, and handle items deleted on the server.
- Reorder calendars, show only one, and choose default calendars for new events and tasks. These settings are saved in the current browser.
- Undo a deleted task, event or occurrence for 10 seconds. Newer changes on the server are never overwritten. Undo is not offered for meetings with participants.
- Edit or delete this and following occurrences of a series. Calvora refuses series it cannot split safely.
- Copy and paste events with `Ctrl`/`Cmd` + `C` and `V`, or copy from the editor. Nothing is saved until confirmed.
- Group calendars in the sidebar, show or hide a whole group, and see which calendars are read-only or hold only events or tasks.
- Set reminders on tasks with a due date and choose default reminders for new items. Snooze for 5, 10 or 30 minutes and review recent reminders. Reminders work only while Calvora is open.
- Swipe to the previous or next period on touch screens, and find out how to install the app.
- Recurring search results open the next occurrence, or one in the chosen date range.
- Android dev.5: hourly day and week views, search, calendar visibility, event duplication, display preferences, default calendars, side-by-side conflicts and editing of simple series rules.
- Ask before discarding unsaved event or task changes, deleting an entire series, or changing its start or recurrence. Series confirmations list example dates.

### Fixed
- Preserve literal percent escapes in event and task UIDs when editing, deleting or scheduling them.
- Resolve custom timezone definitions within each calendar resource instead of sharing definitions between accounts.
- Keep the same calendar order after login and reload, so the default destination for new events and tasks does not change.
- Edit only the selected task when tasks in different calendars share a UID.
- Save and show all-day events on the chosen dates in every timezone. Previously they could be saved a day early east of UTC and appear on two days. Events already saved on the wrong date are not changed automatically.
- Write a single `VALUE=DATE` parameter for all-day dates.
- Keep the dates of a recurring series when only its title or other details change. Previously, editing the whole series from a later occurrence moved its start. Editing now defaults to the selected occurrence.
- Keep deleted and edited occurrences matched to their series when the whole series moves. Previously, deleted occurrences could return and rescheduled ones could appear twice.
- Keep the duration of an edited occurrence when the series uses `DURATION` instead of `DTEND`.
- Keep the due time of a task when editing its other fields, and show all-day deadlines on the same date in every timezone.
- Keep the text of a new task when saving fails. Retrying after a lost response no longer creates a duplicate.
- Keep task drafts when the tasks panel closes or the layout changes, and do not sign out while a change is being saved.
- Return focus to the button that opened a drawer, and show the full timezone name on phones.
- Include the last day of a series that ends on a date, in every timezone.
- Show the first event of a series defined only by extra dates, and read extra dates in UTC correctly.
- Refuse recurrence rules that can never occur, and no longer hang when another app has stored one.
- Resolve a conflict against the current server version. Previously, accepting an item deleted on the server failed.
- Fill the whole Month view when a month spans fewer than six weeks.

## [0.2.0] - 2027-01-01

### Added
- **HTTP Digest authentication** in the CalDAV client (RFC 7616 / RFC 2617: `MD5`, `MD5-sess`, `SHA-256`, `SHA-256-sess`, `SHA-512-256`, `SHA-512-256-sess`, `qop=auth` and legacy fallback, automatic Basic-to-Digest negotiation on `401`, challenge caching, and `stale=true` nonce refresh). Baïkal now works out of the box with its default Digest setting.
- **Instant search (`GET /api/search` & `SearchModal`)** across cached event titles, descriptions and locations, plus task titles and descriptions. Includes Unicode normalization and case-insensitive matching, `/` and `Ctrl+K` / `Cmd+K` shortcuts, keyboard navigation, jumping to out-of-range event dates, and focusing completed tasks on mobile.
- **Background auto-sync (`useAutoSync`)** running incremental CalDAV sync every 2 minutes, when returning to a hidden tab, or when reconnecting online, with a shared 30-second cooldown, overlap protection, and quiet refreshes.
- **Connection rate limiting & session cleanup:** Per-peer rate limiting on `POST /api/auth/connect` (`429 Too Many Requests` + `Retry-After`) and automatic deletion of expired sessions on startup, login, expired lookup, and hourly background sweep.
- **Baïkal Digest CI fixture** (`docker-compose.baikal.yml`, `docker/baikal/seed.php`, and live Baïkal Digest integration test in GitHub Actions).
- Open-source community files: `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, and `.github/dependabot.yml`.

### Fixed
- Background refreshes no longer clear unsaved event fields or silently move a draft to a different calendar when permissions change.
- A new session no longer reopens the previous session's editor or search after sign-out or session expiry.
- An open search now refreshes after sync and keeps the selected result when another match disappears.
- Concurrent incremental refreshes of the same account share one sync. Restarting during a sync no longer leaves the account stuck in `syncing`; the last successful timestamp and sync tokens are retained.

## [0.1.0] - 2026-12-30

### Added
- Initial public self-hosted release of Calvora.
- Hono REST API, Drizzle SQLite cache with WAL mode, AES-256-GCM encrypted CalDAV credentials, and `HttpOnly` cookie sessions.
- Lossless iCalendar (`ical.js`) read/write preserving unknown properties, `VALARM`, `ATTENDEE`, `VTIMEZONE`, and `RECURRENCE-ID` exceptions.
- Incremental CalDAV sync (`sync-token`, `getctag`, `getetag`) with `If-Match` / `If-None-Match` ETag conflict detection and resolution UI.
- React + Vite + Tailwind + TanStack Query frontend with Week, Day, and Month views, `VTODO` sidebar, drag-and-drop event move/resize, task time-blocking, responsive drawers, light/dark themes, and keyboard shortcuts.
- Single-container multi-arch (`linux/amd64`, `linux/arm64`) production Docker image published to GHCR.

[Unreleased]: https://github.com/Wikus12345yt/calvora/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/Wikus12345yt/calvora/compare/v0.2.0...v0.4.0
[0.2.0]: https://github.com/Wikus12345yt/calvora/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Wikus12345yt/calvora/releases/tag/v0.1.0
