# Calvora v0.3.0 — Development checklist

Current stable release: [v0.2.0](https://github.com/Wikus12345yt/calvora/releases/tag/v0.2.0). Work on this branch is not part of that image.

## 1. Create and rename calendars

- [x] Accept validated display names in the authenticated API. Never take a DAV URL or an account ID from the request body.
- [x] Create calendars below the discovered calendar home using `MKCALENDAR` and a generated collection identifier.
- [x] Rename the existing collection with `PROPPATCH`, check individual DAV property statuses and leave its URL and events untouched.
- [x] Keep local visibility and color settings separate. Protect read-only calendars and account boundaries.
- [x] Coordinate writes with account sync. Do not remove unrelated cached calendars or discard drafts during a metadata refresh.
- [x] Add accessible controls to the desktop sidebar and mobile drawer, including validation, cancellation, pending and error states.
- [x] Cover invalid names, denied writes, partial DAV failures, session isolation and sync races with automated tests.
- [x] Verify persistence against disposable Radicale (Basic) and Baïkal (Digest) servers, including a fresh discovery after renaming.
- [x] Run Chromium E2E, type checks, tests, production build and dependency audit; document usage and limits.

Local verification for calendar management: **138 tests passed** (92 server unit, 29 web unit, 6 live integration and 11 Chromium E2E). Workspace type checks and production build passed. The production dependency audit reported no known vulnerabilities.

### Calendar management API

All routes require an authenticated session. Names are trimmed, single-line strings of 1–120 characters. The server chooses the account and collection URL.

| Method and path | Request | Success |
| --- | --- | --- |
| `GET /api/calendars` | — | `200 { calendars }` |
| `POST /api/calendars` | `{ displayName }` | `201 { calendar }` |
| `PATCH /api/calendars/:id` | `{ displayName?, visible?, color? }` (at least one field) | `200 { calendar }` |

A rename is confirmed by the upstream server before local settings are saved. Visibility and color changes alone do not require upstream write access. Calendar deletion is intentionally excluded.

## 2. Next work, subject to verification before release

- [ ] Export a single event and a calendar as `.ics`; preserve time zones, recurrence exceptions, alarms and custom fields.
- [ ] Import `.ics` with preview, validation, duplicate handling and explicit destination selection.
- [ ] Edit `VALARM` reminders and offer opt-in browser notifications with clear delivery limits.
- [ ] Add week-start, 12/24-hour and English/Polish preferences.
- [ ] Move events in Month view while preserving duration, recurrence scope and local time across DST boundaries.
- [ ] Add a PWA manifest and app icons without caching private calendar responses.

## Release gates

- [ ] Review the final scope, changelog, upgrade instructions and CI results.
- [ ] Obtain release approval before publishing a new tag or moving `latest`.
