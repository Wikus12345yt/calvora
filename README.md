<p align="center">
  <img src="apps/web/public/assets/calvora.svg" alt="Calvora logo" width="72" height="72" />
</p>

<h1 align="center">Calvora</h1>

<p align="center">
  <strong>"Immich for Calendar"</strong> — A lightweight, open-source, self-hosted CalDAV web client with modern UX (inspired by Google Calendar &amp; Morgen), zero telemetry, zero external CDNs, and zero vendor lock-in.
</p>

<p align="center">
  <a href="https://github.com/Wikus12345yt/calvora/actions/workflows/ci.yml">CI</a> ·
  <a href="https://github.com/Wikus12345yt/calvora/releases">Releases</a> ·
  <a href="LICENSE">MIT License</a> ·
  <a href="docs/ARCHITECTURE_PHASE_1.md">Architecture</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="#project-roadmap">Roadmap</a>
</p>

## Screenshots

<p align="center">
  <img src="docs/screenshots/week-light.png" alt="Calvora week view with multi-calendar colors and VTODO sidebar in light mode" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/week-dark.png" alt="Calvora week view with multi-calendar colors and VTODO sidebar in dark mode" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/mobile-day-dark.png" alt="Calvora responsive mobile day view in dark mode" width="38%" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/mobile-tasks-dark.png" alt="Calvora responsive mobile tasks drawer in dark mode" width="38%" />
</p>

<details>
  <summary>CalDAV sign-in screen</summary>
  <p align="center">
    <img src="docs/screenshots/connect-light.png" alt="Calvora CalDAV connection screen in light mode" width="75%" />
  </p>
</details>

## Deploy with Docker Compose

> **[Calvora v0.4.0](https://github.com/Wikus12345yt/calvora/releases/tag/v0.4.0)** adds calendar management, `.ics` import and export, reminders, a recurrence editor, undo and a Polish interface. See the [upgrade instructions](#backups-and-upgrades) before updating an existing installation.

Calvora is a **client**, not a CalDAV server. Use an existing CalDAV account, or try the [development stack with Radicale](#run-locally-with-docker). The production image serves the React app and `/api` from one Node.js process. No separate Vite server is needed.

On a host with Docker Compose v2 and OpenSSL, start from a fresh checkout:

```sh
git clone https://github.com/Wikus12345yt/calvora.git
cd calvora
# First installation only. Never overwrite an existing secret.
(umask 077; set -C; printf 'APP_SECRET=%s\n' "$(openssl rand -hex 32)" > .env)
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:3001/api/health
```

Forward **HTTPS** from a reverse proxy on the same host to `http://127.0.0.1:3001` at the site root. Preserve the public `Host` header including any non-default port for browsers that omit `Sec-Fetch-Site`. Keep the instance private or restrict access at the proxy: the login form lets a user specify a server for the backend to contact. Use the CalDAV URL reachable **from the container**; `localhost` there is Calvora itself. Prefer HTTPS for the upstream connection too.

| `.env` setting | Default | Purpose |
| --- | --- | --- |
| `APP_SECRET` | Required | Random, persistent secret of at least 32 characters. Losing it makes stored CalDAV passwords unreadable. |
| `CALVORA_PORT` | `3001` | Host port, published on `127.0.0.1` only. |
| `COOKIE_SECURE` | `true` | Require HTTPS for the session cookie. Disable only for isolated HTTP testing. |
| `SESSION_TTL_DAYS` | `30` | Session lifetime, 1–365 days. |
| `CALDAV_ALLOWED_ORIGINS` | Empty | Comma-separated trusted CalDAV origins, e.g. `https://dav.example.org,https://dav.example.net:8443`. Empty permits any HTTP(S) server. |

**Recommended:** set `CALDAV_ALLOWED_ORIGINS` before granting access to other users. Include the scheme and non-default port, but not the path, query, credentials or fragment. For example, a Baïkal account at `https://dav.example.org/dav.php/` uses `https://dav.example.org` in the allowlist. The policy applies to both new connections and subsequent requests for saved accounts. Use the final server URL: Calvora refuses cross-origin redirects and DAV resource URLs.

### AMD64 and ARM64 builds

Tagged releases (`v*`) publish multi-architecture (`linux/amd64`, `linux/arm64`) images to GitHub Container Registry via GitHub Actions:

```sh
docker pull ghcr.io/wikus12345yt/calvora:0.4.0
```

Compose builds for the host by default (`build: .`). To use a published image instead, replace `build: .` with `image: ghcr.io/wikus12345yt/calvora:0.4.0` in `docker-compose.yml` and run `docker compose up -d --wait`. Pin a version for predictable upgrades; `latest` follows new releases.

To export both Linux variants locally as an OCI archive, use a Buildx builder with multi-platform support:

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  -t calvora:local --output type=oci,dest=calvora.oci.tar .
```

The build runs on the builder's architecture. Cross-building requires the `better-sqlite3` prebuilt binding for the target; if it is unavailable, build natively on that platform instead. Both AMD64 and ARM64 (`linux/arm64`, tested natively on Raspberry Pi 5) images were verified as non-root containers with a read-only root filesystem against Radicale and Baïkal, including restarts, SQLite integrity and upgrades from v0.2.0.

### CalDAV compatibility

| Server | URL example | Verified configuration |
| --- | --- | --- |
| Radicale | `https://dav.example.org/` | Login, discovery, event and task writes, external edits, ETag conflicts and sync. The development stack includes a test instance. |
| Baïkal 0.10.1 | `https://dav.example.org/dav.php/` | HTTP Basic and Digest with SQLite. The Digest integration suite checks authentication, discovery, event creation, external edits, incremental sync, search and deletion. |

Calvora supports HTTP Basic and Digest authentication. It initially sends Basic credentials and retries with Digest when the server returns a supported `401` challenge. Baïkal users can keep the default Digest setting. Include any installation subdirectory before `dav.php/`.

**Use HTTPS for both the web application and CalDAV server.** Digest negotiation is not a replacement for transport encryption. Supported Digest challenges include MD5, SHA-256 and SHA-512-256, their session variants, `qop=auth` and legacy challenges without `qop`. Servers requiring only `auth-int` are not supported.

### Backups and upgrades

The named `calvora_data` volume holds `/data/calvora.db`, including sessions, cached calendars and unresolved edits. Back up the entire volume while Calvora is stopped and protect `.env` separately. Also back up the upstream CalDAV server. Do **not** run `docker compose down -v` to update: it deletes the volume.

**Using a published image:** keep your existing `APP_SECRET`, volume and Compose project name. Set the image tag to `0.4.0`, then run `docker compose pull calvora` and `docker compose up -d --wait`. Users behind the same reverse proxy share a login limit; see [Security & Privacy](#security--privacy).

**From v0.2.0 to v0.4.0:** there are no database migrations, and existing sessions stay signed in. All-day events that v0.2.0 saved on the wrong date, and series it moved, are not repaired automatically. To go back, stop Calvora, restore the volume backup with the same `APP_SECRET` and set the previous image tag. Changes already saved on the CalDAV server remain there.

**Building from source:**

```sh
# After taking a backup, from the same checkout and with the same .env:
git pull --ff-only
docker compose up -d --build --wait
docker compose logs --tail=50 calvora
```

## Run locally with Docker

**Development preview only.** Use a recent Docker Compose plugin with `up --wait` support. You do not need Node.js or pnpm installed on the host. The first start downloads dependencies and may take a few minutes.

```sh
git clone https://github.com/Wikus12345yt/calvora.git
cd calvora
docker compose -f docker-compose.dev.yml up --wait
```

Open **http://127.0.0.1:5173** and connect with these disposable development credentials:

| Field | Value |
| --- | --- |
| CalDAV server URL | `http://radicale:5232/` (pre-filled) |
| Username | `testuser` |
| Password | `testpass` |

The API, not the browser, connects to CalDAV. `radicale` is the Compose service name. From outside Docker, the test server is at `http://127.0.0.1:5232/`. Set `VITE_DEFAULT_CALDAV_URL` before starting Compose to change the form default. This value is public; do not include credentials.

Radicale creates **Calvora Dev** (events and tasks) when a user first signs in. It does not change existing accounts or overwrite calendars. If you have an older empty test account, create a calendar in the Radicale web UI or try a fresh development volume.

All published ports bind to `127.0.0.1`. The stack uses a fixed development secret, plain-text test credentials and HTTP cookies without `Secure`. **Do not expose it to the internet or use real calendar data.**

```sh
# Check readiness, inspect startup logs, or stop without removing data.
docker compose -f docker-compose.dev.yml ps
docker compose -f docker-compose.dev.yml logs --tail=80 server
curl -fsS http://127.0.0.1:5173/api/health
docker compose -f docker-compose.dev.yml down
```

Named volumes keep the SQLite cache and Radicale data across restarts. Adding `-v` to `down` **deletes both**, including the source calendars on this development server.

## Tests

With the development stack running, execute these from the repository root. Integration tests and browser tests write temporary resources on the local test server. Run them sequentially against disposable data.

```sh
docker compose -f docker-compose.dev.yml exec server pnpm typecheck
docker compose -f docker-compose.dev.yml exec server pnpm test
docker compose -f docker-compose.dev.yml exec server pnpm test:integration
docker compose -f docker-compose.dev.yml exec server pnpm build

# Install Chromium and its OS dependencies once per new server container.
docker compose -f docker-compose.dev.yml exec server pnpm --filter @calvora/web exec playwright install --with-deps --only-shell chromium
docker compose -f docker-compose.dev.yml exec server pnpm test:e2e
```

`pnpm test` runs Vitest without a live CalDAV server. `test:integration` uses an in-memory SQLite database and real Radicale, including an independent HTTP client for concurrent edits. `test:e2e` drives Chromium through Vite and the running API using the default Docker URL and test account.

To include the disposable Baïkal Digest server used in CI, start the development stack with both Compose files:

```sh
docker compose -f docker-compose.dev.yml -f docker-compose.baikal.yml up -d --wait
docker compose -f docker-compose.dev.yml -f docker-compose.baikal.yml exec -T server pnpm test:integration
docker compose -f docker-compose.dev.yml -f docker-compose.baikal.yml down
```

Baïkal is available only within the Compose network at `http://baikal/dav.php/` with the same disposable credentials as Radicale. Its database is ephemeral. Without this override, the Baïkal test is skipped.

---

## Android app (development preview)

`apps/android` contains a native Kotlin and Jetpack Compose client (`0.1.0-dev.5`). It is not a WebView, and it needs a running Calvora server that is reachable over HTTPS. It requires Android 8.0 or later.

Browse the 60-day agenda or select a date in Month to see its events and create one on that day. You can edit events and tasks, set CalDAV reminders, and compare conflicting versions side by side before keeping either one. Turn on **Alerts** to sync in the background about every 30 minutes and receive local reminders for visible calendars. Alerts are off by default, contain no event details and can arrive late or be skipped when Android saves power. For new events or edits of simple series, choose daily, weekly, every two weeks, monthly or yearly recurrence, preview the first dates and select a total occurrence count or no end; unsupported rules stay read-only and preserved. Use the web app for weekday, position or end-date rules. Hourly day and week views, search, calendar visibility, event duplication, default calendars and display preferences are also available. There is no offline mode and no published APK yet. Automated tests cover the client and its screens, but the app has not been tested on a physical device.

To build a debug APK, install JDK 21 and the Android SDK, set `ANDROID_HOME`, then run:

```bash
cd apps/android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

## Why Calvora?

Self-hosters running lightweight, rock-solid CalDAV servers like **Radicale** or **Baikal** often have to choose between heavyweight groupware suites (such as Nextcloud) just to get a responsive web UI, or dated web clients lacking optimistic updates, keyboard shortcuts, and `VTODO` time-blocking.

**Calvora** bridges that gap:

- **Your server owns your data.** Calvora reads and writes events (`VEVENT`) and tasks (`VTODO`) via CalDAV. See [verified configurations](#caldav-compatibility) for Radicale and Baïkal.
- **Fast local reads.** SQLite indexes dates and recurrence metadata alongside the raw `.ics` payload. The UI applies edits optimistically and rolls back failed writes.
- **Lossless iCalendar preservation.** Edits modify the parsed calendar via `ical.js` instead of rebuilding from indexed columns, preserving unknown `X-*` properties, `VALARM`, `ATTENDEE`, `VTIMEZONE`, and `RECURRENCE-ID` overrides.
- **Self-hosting.** The production image runs the UI and API in one container with a persistent SQLite volume. The development stack adds a disposable Radicale server.

---

## Key Capabilities

### 1. CalDAV Connectivity & Security
- **Basic and Digest authentication:** Automatic negotiation, cached Digest challenges and stale nonce refresh. No authentication mode selection is required.
- **Auto-discovery (`PROPFIND`):** Connect using a CalDAV server URL, username, and password; automatically resolves current-user-principal and `calendar-home-set`.
- **Encrypted credentials at rest:** CalDAV passwords are encrypted in SQLite using **AES-256-GCM** with an HKDF-derived key from `APP_SECRET` and per-record random 96-bit IVs.
- **Hardened backend sessions:** Browser clients authenticate through opaque random tokens stored in `HttpOnly`, `SameSite=Lax` cookies (only SHA-256 digests are persisted in SQLite).

### 2. Incremental Sync Engine & SQLite Cache
- **Background sync:** While signed in, online and viewing the tab, Calvora checks for changes every two minutes. Returning to the tab or reconnecting also triggers a check, subject to a 30-second cooldown. Automatic checks skip pending writes and overlapping syncs. Successful background refreshes are silent; errors and new conflicts are surfaced. Manual sync remains available.
- **Incremental sync:** Uses `DAV:sync-token` (RFC 6578) where supported, with automatic fallback to `cs:getctag` and `DAV:getetag` diffing.
- **Dual storage model:** Stores raw `.ics` payloads in `calendar_objects` while indexing normalized UTC bounds and recurrence metadata (`start_at_utc`, `end_at_utc`, `rrule`, `recurrence_until_utc`) in dedicated tables.
- **Conflict protection:** Conditional writes send `If-Match: "<etag>"` (or `If-None-Match: *` on creation). A `412 Precondition Failed` surfaces in the conflict modal (`keep_local` / `keep_remote` / `keep_both`), and a full refresh never discards an unresolved local draft.

### 3. Modern Calendar & Time-Blocking UI
- **iCalendar import:** In **Calendars**, select the upload icon, choose a writable destination and a trusted UTF-8 `.ics` file, then select **Preview**. Calvora checks the file against the local cache without writing to CalDAV. Review the events, tasks, series exceptions and duplicate UIDs, then confirm the import. The preview expires after 10 minutes or when your session ends.
- **Import limits:** One iCalendar 2.0 file per import, up to 256 KiB and 100 distinct UIDs. Each series and its exceptions count as one item. Daily, weekly, monthly and yearly rules are supported. Scheduling requests, meetings with an organizer and attendees, and email alarms are rejected. A large export may need to be split before importing.
- **Duplicate and error handling:** Existing UIDs in the destination are skipped, not updated. Calvora checks the server again before creating new resources. If a write fails or cannot be confirmed, the import stops and earlier successful writes are kept. Sync and check the destination before retrying. An import is not an atomic restore.
- **iCalendar downloads:** Select the download icon next to a calendar to export its saved events and tasks, including completed tasks. In an existing event's editor, use the download icon to export the saved event or its **entire recurring series**. Unsaved form edits are neither included nor discarded. Read-only calendars can also be exported.
- **Export limits:** Downloads use the authenticated account's local SQLite cache and do not request data from CalDAV. Sync first for the newest changes. A full export requires a non-empty calendar, no unresolved or pending changes, and no active or failed account sync. Conflicting definitions of a timezone prevent a combined download rather than silently changing event times. Exports are limited to 10,000 saved resources and 16 MiB of source data. Downloaded `.ics` files are unencrypted and may include private notes and attendee details; protect them accordingly. They are not a replacement for server backups.
- **Calendar management:** Open **Calendars** on mobile or use the desktop sidebar. Select **+** to create a calendar for events and tasks, or the pencil next to a writable calendar to rename it. Enter a single-line name (up to 120 characters) and confirm. Names are saved on your CalDAV server; colors, visibility, custom ordering, sidebar groups, show-only filtering and separate event/task defaults remain local to Calvora per account in the current browser. Read-only calendars and event/task component support are labelled. Renaming does not move the collection or rewrite its events. The server must allow `MKCALENDAR` and `PROPPATCH`, respectively. Failed writes leave the draft available for correction. Calendar deletion is not supported.
- **Reminders:** Add or remove display reminders on events (for one occurrence or a whole series) and on tasks with a due date, and configure default reminders for new items. Alarms that Calvora cannot edit, such as email, audio and repeating alarms, stay unchanged. Browser notifications are off by default, cover visible calendars, support 5/10/30-minute snooze and a recent reminder history, need HTTPS (or localhost) and work only while Calvora is open.
- **Language and display:** Choose English or Polish, the first day of the week and 12-hour or 24-hour time in **Calendars**. These settings are saved in the current browser. The first visit follows the browser language. Most server errors are translated; a few detailed ones remain in English, and date and time inputs follow the browser language.
- **Install as an app:** Supported browsers can install Calvora with its own icon and window, with in-app installation guidance where supported. Installation needs HTTPS (or localhost). There is no offline mode.
- **Instant search:** Press `/`, `Ctrl+K` or `Cmd+K`, or use the search button. Search cached event titles, descriptions and locations, plus task titles and descriptions, including completed tasks. Enter 2–120 characters or choose filters by calendar, type (`event` / `task`), status (`open` / `completed` / `overdue`) and date range, or type inline operators (`calendar:`, `after:`, `type:`, `status:`). Sort by relevance or date and load additional pages beyond 30 matches. Results are scoped to your account and exclude events from hidden calendars. Use `↑` / `↓`, `Enter` and `Esc` to navigate, open or close results. Results refresh after sync without clearing the search field. Recurring results open the next occurrence (or the next one in the chosen date range).
- **Responsive layout:** Calendar settings and tasks are docked on wide screens and open as drawers on smaller screens. Swipe between periods on touch screens. Use the task's **Time-block** button when the task drawer is open.
- **Light and dark modes:** Calvora follows the device theme initially. Use the sun or moon button to switch and save your preference in this browser.
- **Week (default), Day, and Month views** with a selectable IANA time zone.
- **Agenda and phone layout:** Agenda lists 14 days of events and due tasks by day, moves by a week, puts overdue tasks at the top, and supports quick completion and scheduling without dragging. On phones, calendars, search, tasks and new events are in a bottom bar.
- **Event productivity & undo:** Build recurrence rules (intervals, weekdays, positions such as last Friday or first working day, count or end date, five-date preview), duplicate events or series, move events between calendars (refused for meetings with participants), copy and paste events, and undo deleted tasks, events or occurrences for a short window without overwriting newer server edits. See the [v0.4 checklist](docs/TODO_V0_4.md).
- **Optimistic mutations:** Create, edit, and delete events (including `RRULE`, `EXDATE`, and `RECURRENCE-ID` exceptions) with immediate UI feedback and rollback on error.
- **Move and resize:** In Day or Week, drag a synced timed event to another slot, or drag its bottom edge to change its end time. The preview snaps to 15 minutes. Press `Esc` to cancel. In Month view, drag a timed or all-day event to another day; its local start time and duration stay the same. Dragging a repeating event changes only that occurrence. Use the event editor to change a whole series.
- **Tasks & deadlines:** Filter overdue tasks, sort tasks, and edit priority, categories, completion percentage, due date and optional due time. Leave the time empty for an all-day deadline, which stays on the same date in every timezone.
- **Editing a series:** Changes apply to the selected occurrence unless you choose **This and following** or **Entire series**. Series that cannot be split safely are refused with an explanation. Moving the entire series also moves its edited and deleted occurrences; occurrences you rescheduled separately keep their own time. Destructive series actions show example dates before confirming.
- **`VTODO` time-blocking:** Drop an open task onto the time grid to create a linked event for its estimated duration. The task stays open. You can also use the **Time-block** button. At least one writable event calendar must be visible.
- **Keyboard shortcuts:** `N` (new event), `T` (today), `D` / `W` / `M` / `A` (Day / Week / Month / Agenda), `J` / `K` (next / previous period), `/` / `Ctrl+K` / `Cmd+K` (search), and `Ctrl+C` / `Ctrl+V` (`Cmd+C` / `Cmd+V`, copy / paste event).

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Monorepo** | `pnpm` workspaces (`apps/server`, `apps/web`, `packages/shared`) |
| **Backend** | TypeScript (strict), Node.js 22.12+, Hono |
| **Database & ORM** | SQLite (`better-sqlite3` in WAL mode) + Drizzle ORM |
| **CalDAV & iCalendar** | Typed HTTP/XML CalDAV client + `ical.js` |
| **Validation** | Zod schemas shared across frontend and backend |
| **Frontend** | React, Vite, TypeScript (strict), Tailwind CSS, TanStack Query |
| **Android (preview)** | Kotlin, Jetpack Compose, WorkManager, OkHttp (`apps/android`) |
| **Testing** | Vitest (backend & frontend unit tests + live Radicale and Baïkal integration suites), Playwright (Chromium E2E), JUnit + Robolectric (Android) |
| **Development** | Docker Compose (`docker-compose.dev.yml`) with Node.js 22 and Radicale |
| **Deployment** | Multi-stage Docker build, non-root Node.js 22 runtime and SQLite volume |

---

## Architecture

Calvora enforces strict one-way layering (`CalDAV Client -> Sync & Cache Service -> REST API -> UI`):

```text
┌────────────────────────────────────────────────────────────┐
│                        Web Client                          │
│   React + Vite + Tailwind + TanStack Query (Optimistic)    │
└─────────────────────────────┬──────────────────────────────┘
                              │ REST / JSON (Zod-validated)
                              ▼
┌────────────────────────────────────────────────────────────┐
│                     Hono REST API                          │
│      HttpOnly Session Auth · Zod Input Validation          │
└─────────────────────────────┬──────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────┐
│                  Sync & Cache Service                      │
│      SQLite (Drizzle) · ical.js · ETag Conflicts           │
└─────────────────────────────┬──────────────────────────────┘
                              │ PROPFIND / REPORT / PUT / DELETE
                              │ MKCALENDAR / PROPPATCH
                              ▼
┌────────────────────────────────────────────────────────────┐
│                   Typed CalDAV Client                      │
│     HTTP/XML · Basic / Digest · If-Match / If-None-Match   │
└─────────────────────────────┬──────────────────────────────┘
                              │
                              ▼
               Radicale / Baikal / CalDAV Server
```

For the complete Phase 1 specification—including the monorepo tree, Drizzle SQLite schema, REST API contract, and CalDAV sync & `.ics` round-tripping rules—see [`docs/ARCHITECTURE_PHASE_1.md`](docs/ARCHITECTURE_PHASE_1.md).

---

## Monorepo Layout

```text
calvora/
├── .github/
│   ├── dependabot.yml           # Weekly dependency update checks
│   └── workflows/ci.yml         # CI, Radicale + Baïkal, Playwright and GHCR release publishing
├── apps/
│   ├── android/                 # Native Kotlin + Jetpack Compose app (development preview)
│   ├── server/                  # Hono REST API, CalDAV client, Sync engine, Drizzle SQLite
│   └── web/                     # React + Vite + Tailwind + TanStack Query frontend
├── packages/
│   └── shared/                  # Zod schemas, API contracts, shared domain types
├── docker/
│   ├── baikal/                  # Disposable Digest integration fixture
│   └── radicale/                # Pre-configured Radicale server for local dev & tests
├── docs/
│   ├── TODO_V0_2.md             # Completed v0.2.0 release checklist
│   ├── TODO_V0_3.md             # Completed v0.3.0 checklist and calendar/ICS API (shipped in v0.4.0)
│   ├── TODO_V0_4.md             # v0.4.0 release checklist, API additions and verification gates
│   ├── screenshots/             # Desktop and mobile UI previews (light & dark themes)
│   └── ARCHITECTURE_PHASE_1.md  # Phase 1 architecture, DB schema, and API contract
├── Dockerfile                   # Build React and the Hono API, package runtime dependencies
├── docker-compose.yml           # Single-container deployment
├── docker-compose.dev.yml       # Local development stack (Calvora + Radicale)
├── docker-compose.baikal.yml    # Optional Baïkal Digest test service
└── pnpm-workspace.yaml
```

---

## Project Roadmap

See the [full project plan](PLAN.local.md) for the Android, web and server backlogs, release checks and proposed milestones through v1.0.

See the [v0.4.0 checklist](docs/TODO_V0_4.md) for this release, and the [v0.3.0](docs/TODO_V0_3.md) and [v0.2.0](docs/TODO_V0_2.md) checklists for earlier work. Release history is maintained in the [changelog](CHANGELOG.md).

- [x] **Phase 1 — Architecture & Contracts:** Monorepo directory layout, Drizzle SQLite schema, REST API contract, and CalDAV sync + lossless `.ics` design (`docs/ARCHITECTURE_PHASE_1.md`).
- [x] **Phase 2 — Backend Foundation & Sync Engine:** Workspace setup, `docker-compose.dev.yml` with Radicale, typed CalDAV client, SQLite cache & sync service, Hono API, and Vitest unit tests.
- [x] **Phase 3 — Frontend Core:** CalDAV login & auto-discovery screen, Week/Day/Month views with IANA timezones, keyboard shortcuts, optimistic updates, conflict resolution UI, and `VTODO` sidebar.
- [x] **Phase 3.5 — Docker & Testing Stabilization:** One-command Docker dev startup, service health checks, auto-provisioned Radicale test calendar, localhost-only dev ports, frontend unit tests, live Radicale integration tests, and Playwright Chromium E2E tests.
- [x] **Phase 4 — Drag-and-Drop & Production Docker:** Move and resize events, drag tasks onto the calendar, and serve the frontend and API from one container.
- [x] **Phase 5 — Public Release Readiness (`v0.1.0`):** Responsive mobile/tablet drawers, light & dark themes, brand logo & favicon, README screenshots, security hardening (`CALDAV_ALLOWED_ORIGINS`, CSP, Fetch Metadata CSRF check, zero production `pnpm audit` advisories), GitHub Actions CI, and automated GHCR multi-arch release publishing.
- [x] **`v0.2.0` — Sync, search and compatibility:** Automatic refresh, instant event and task search, Baïkal Digest support, connection throttling, session cleanup and live tests against both CalDAV servers.
- [x] **`v0.4.0` — Everyday productivity:** Calendar management, `.ics` import and export, reminders, English and Polish, recurrence editor, series splits, moves between calendars, undo, search filters, calendar groups and app installation. Includes the work planned for `v0.3.0`.

---

## Security & Privacy

- **Connection throttling:** `POST /api/auth/connect` permits 10 attempts per rolling 60 seconds per direct TCP peer, per server process. Excess attempts return `429` and `Retry-After`. Forwarded client IP headers are not trusted. Users behind the same reverse proxy share a bucket; configure additional per-client protection at the proxy.
- **Session cleanup:** Expired session records are removed at startup, on successful login, when an expired token is presented and during an hourly sweep. This does not delete cached calendars or stored account credentials.
- **Search privacy:** Search runs on the local SQLite cache and does not send queries to the CalDAV server. Search terms appear in request URLs; redact query strings in reverse proxy access logs.

- **Production Compose:** The process runs as `node` with a read-only root filesystem, all Linux capabilities dropped, and a writable `/data` volume. The session cookie defaults to `Secure`.
- **Trusted upstreams:** Keep the instance private, configure `CALDAV_ALLOWED_ORIGINS` and limit outbound network access to trusted servers. The allowlist is not a substitute for access controls, DNS security or a firewall. HTTP Basic credentials must travel over HTTPS outside isolated development networks.
- **Browser and API protections:** The production UI uses a same-origin script policy and disallows framing. API responses use `Cache-Control: no-store`; request bodies are limited to 1 MiB. Browser writes marked cross-origin by Fetch Metadata are rejected unless explicitly trusted.
- **Zero telemetry & zero external CDNs:** No analytics, crash reporters, or external runtime CDN requests. Initial development setup requires network access to pull container images, npm packages, and optional Playwright browser binaries.
- **Credential isolation:** CalDAV passwords are encrypted at rest with AES-256-GCM; raw credentials are never returned to the browser. The local SQLite cache itself stores readable calendar projections and `.ics` payloads, so protect the data volume and backups accordingly.
- **Conflict protection:** Event and task updates use ETag preconditions. New calendars use generated collection URLs and `If-None-Match: *`. Calendar renames require a successful DAV property response; the event conflict dialog does not apply to concurrent changes of a calendar name.
- **Development stack warning:** The fixed `APP_SECRET`, plain-text Radicale test account, and `COOKIE_SECURE=false` in `docker-compose.dev.yml` are strictly for local development on a trusted machine.

---

## License

Released under the [MIT License](LICENSE).
