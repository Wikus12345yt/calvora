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

## 2. iCalendar export

- [x] Download the original saved event resource, including an entire recurring series and its exceptions.
- [x] Combine saved events and tasks into a single `VCALENDAR` while preserving `VTIMEZONE`, `VALARM`, `EXDATE`, `RECURRENCE-ID`, attendees and custom component properties.
- [x] Deduplicate identical timezone definitions and reject incompatible definitions rather than silently shifting event times.
- [x] Enforce session ownership, prevent partial exports during unresolved writes or conflicts, and return private, non-cacheable attachments.
- [x] Add download controls to the calendar sidebar and event editor, including read-only calendars and error handling.
- [x] Verify authenticated downloads and preservation of unsaved editor fields in Chromium.
- [x] Complete the expanded client and live Radicale/Baïkal regression checks.

**Verified locally in Docker:** 105 server unit tests, 40 web unit tests, 6 live integration tests and 11 Chromium E2E tests passed (162 total). The monorepo typecheck and production build passed. The production dependency audit reported no known vulnerabilities.

### Export API

| Method and path | Success |
| --- | --- |
| `GET /api/calendars/:id/export.ics` | `200 text/calendar` containing saved events and tasks |
| `GET /api/calendars/:id/events/:objectId/export.ics` | `200 text/calendar` containing the original saved event resource |

Both endpoints read the authenticated account's local cache. They never perform DAV writes. A full export requires a non-empty calendar with no unsettled resources and no failed or running account sync. The source-data limit is 16 MiB and 10,000 resources. A downloaded file is unencrypted and must be protected by the user.

## 3. iCalendar import

- [x] Provide an explicit destination selector limited to writable calendars.
- [x] Validate file size, calendar structure, component types, dates, recurrence groups and UIDs before writing anything.
- [x] Preview the proposed changes without making remote writes. Distinguish events, tasks, recurrence overrides and duplicates.
- [x] Keep recurrence masters and exceptions together. Preserve timezone definitions, alarms and custom fields.
- [x] Skip duplicate UIDs by default and never overwrite an existing CalDAV object silently.
- [x] Revalidate the destination and file on confirmation. Generate safe resource URLs independently of imported UIDs and use conditional creates.
- [x] Report partial failures accurately and refresh local data after confirmed writes.
- [x] Cover malformed files, permission changes, account isolation, duplicate handling and real server round trips.

**Verified locally in Docker:** 180 server unit tests, 51 web unit tests, 8 live integration tests and 13 Chromium E2E tests passed (252 total). The monorepo typecheck and production build passed. The production dependency audit reported no known vulnerabilities.

### Import API

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /api/calendars/:id/import/preview` | `{ ics }` | `200 { previewToken, items }` without CalDAV writes |
| `POST /api/calendars/:id/import` | `{ ics, previewToken }` | `200 { items }` with a status for each item |

A `200` confirmation can contain partial results. Check every item status: `imported`, `duplicate`, `failed`, `unconfirmed` or `skipped`. Files are limited to 256 KiB and 100 distinct UIDs.

## 4. Reminders, preferences, Month view and installation

- [x] Edit `VALARM` display reminders on events and preserve alarms the editor does not support.
- [x] Offer opt-in browser notifications with clear delivery limits.
- [x] Add week-start and 12/24-hour preferences.
- [x] Add an English/Polish language preference.
- [x] Move events in Month view while preserving duration, recurrence scope and local time across DST boundaries.
- [x] Add a PWA manifest and app icons without caching private calendar responses.

**Verified locally in Docker:** 194 server unit tests, 99 web unit tests, 8 live integration tests and 20 Chromium E2E tests passed (321 total). The monorepo typecheck and production build passed. The production dependency audit reported no known vulnerabilities.

## Release gates

- [ ] Review the final scope, changelog, upgrade instructions and CI results.
- [ ] Obtain release approval before publishing a new tag or moving `latest`.
