# Calvora v0.4.0 — Release checklist

Status: [v0.4.0 released on 2027-01-02](https://github.com/Wikus12345yt/calvora/releases/tag/v0.4.0). This release also contains everything in the [v0.3.0 checklist](TODO_V0_3.md), which was not released separately.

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

## API additions in v0.4.0

All routes require an authenticated session.

| Method and path | Purpose |
| --- | --- |
| `GET /api/events/recurrence-preview` | Preview up to 5 occurrence dates for a candidate `rrule` before saving |
| `POST /api/events/:uid/move` | Copy an event or series to another writable calendar and remove the source only after confirmation |
| `PATCH /api/events/:uid`, `DELETE /api/events/:uid` | Now support `scope: "following"` in addition to `"this"` and `"all"` |
| `POST /api/undo` | Restore a recently deleted event, occurrence or task using its server-issued `token` without overwriting newer server edits |
| `GET /api/search` | Supports `calendarIds`, `type`, `status`, `from`, `to`, `sort` (`relevance` \| `date`) and `offset` pagination |
| `POST /api/conflicts/:objectId/resolve` | Now supports `keep_both` alongside `keep_local` and `keep_remote`, plus remote deletions |

## Known limits

- Undo is kept in server memory for two minutes and is lost on restart.
- Pasting needs a keyboard. Calendar groups cannot be reordered.
- Search looks at the first 5,000 dates of a series. Pages sorted by date follow the original start of each series.

## Release gates

- [x] Update versions, README, changelog and upgrade instructions.
- [x] Upgrade a v0.2.0 test volume to the v0.4.0 AMD64 image and roll back from a copy.
- [ ] Try swipes, installation, reminders and sign-in on a real phone, including iOS Safari.
- [x] Verify the ARM64 image on hardware or approved emulation. Native `linux/arm64` build tested on Raspberry Pi 5 (`aarch64`) as non-root `node` with a read-only root filesystem: SPA, PWA manifest, health, Radicale Basic (`MKCALENDAR`, `PROPPATCH`, events, recurrence, delete + undo, tasks, search, `.ics` export), Baïkal Digest, restart persistence, SQLite `PRAGMA integrity_check` and `v0.2.0` → `v0.4.0` upgrade all passed.
- [x] Obtain explicit approval before merging to `main` and before tagging `v0.4.0`. The tag publishes the image and moves `latest`. PR #8 merged at `a82c5b2` with green `main` CI ([run 53284213357](https://github.com/Wikus12345yt/calvora/actions/runs/53284213357)).
- [x] After publishing, verify the tag CI, GHCR digests, both architectures and startup. Published `v0.4.0` from `d53b40c` after [main CI 53285818015](https://github.com/Wikus12345yt/calvora/actions/runs/53285818015) and [tag CI 53286305363](https://github.com/Wikus12345yt/calvora/actions/runs/53286305363) passed. Both `ghcr.io/wikus12345yt/calvora:0.4.0` and `:latest` resolve to `sha256:85b3423c5f63fd5d60fc1e323478aa70ac0e81f85b28af9c655103b9eee5fb99` (`linux/amd64`: `sha256:c24c365f15cbf06f4aaffedab8ad378360a9c232d885278785e5d7716e103967`; `linux/arm64`: `sha256:039b2c603f0653f6ae6ff8ce25c4a1c2d891dd367203f25a62ecfa7be6569f59`). Published ARM64 image verified natively on Raspberry Pi 5 (`aarch64`) against Radicale and Baïkal, and published AMD64 image verified locally.
