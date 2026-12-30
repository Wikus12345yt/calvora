# Calvora

> **"Immich for Calendar"** — A lightweight, open-source, self-hosted CalDAV web client with modern UX (inspired by Google Calendar & Morgen), zero telemetry, zero external CDNs, and zero vendor lock-in.

[MIT License](LICENSE) · [Architecture](docs/ARCHITECTURE_PHASE_1.md) · [Roadmap](#project-roadmap)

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

With the default stack running, execute these from the repository root. Integration tests and browser tests write temporary resources on the local test server. Run them sequentially against disposable data.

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

---

## Why Calvora?

Self-hosters running lightweight, rock-solid CalDAV servers like **Radicale** or **Baikal** often have to choose between heavyweight groupware suites (such as Nextcloud) just to get a responsive web UI, or dated web clients lacking optimistic updates, keyboard shortcuts, and `VTODO` time-blocking.

**Calvora** bridges that gap:

- **Your server owns your data.** Calvora reads and writes events (`VEVENT`) and tasks (`VTODO`) via CalDAV. The development stack is verified against **Radicale**; Baikal is a compatibility target.
- **Fast local reads.** SQLite indexes dates and recurrence metadata alongside the raw `.ics` payload. The UI applies edits optimistically and rolls back failed writes.
- **Lossless iCalendar preservation.** Edits modify the parsed calendar via `ical.js` instead of rebuilding from indexed columns, preserving unknown `X-*` properties, `VALARM`, `ATTENDEE`, `VTIMEZONE`, and `RECURRENCE-ID` overrides.
- **Self-hosting.** The current development stack bundles a local Radicale test server. A single-container production build (`linux/amd64`, `linux/arm64`) is planned for Phase 4.

---

## Key Capabilities

### 1. CalDAV Connectivity & Security
- **Auto-discovery (`PROPFIND`):** Connect using a CalDAV server URL, username, and password; automatically resolves current-user-principal and `calendar-home-set`.
- **Encrypted credentials at rest:** CalDAV passwords are encrypted in SQLite using **AES-256-GCM** with an HKDF-derived key from `APP_SECRET` and per-record random 96-bit IVs.
- **Hardened backend sessions:** Browser clients authenticate through opaque random tokens stored in `HttpOnly`, `SameSite=Lax` cookies (only SHA-256 digests are persisted in SQLite).

### 2. Incremental Sync Engine & SQLite Cache
- **Incremental sync:** Uses `DAV:sync-token` (RFC 6578) where supported, with automatic fallback to `cs:getctag` and `DAV:getetag` diffing.
- **Dual storage model:** Stores raw `.ics` payloads in `calendar_objects` while indexing normalized UTC bounds and recurrence metadata (`start_at_utc`, `end_at_utc`, `rrule`, `recurrence_until_utc`) in dedicated tables.
- **Conflict protection:** Conditional writes send `If-Match: "<etag>"` (or `If-None-Match: *` on creation). A `412 Precondition Failed` surfaces in the conflict modal (`keep_local` / `keep_remote`), and a full refresh never discards an unresolved local draft.

### 3. Modern Calendar & Time-Blocking UI
- **Week (default), Day, and Month views** with a selectable IANA time zone.
- **Optimistic mutations:** Create, edit, and delete events (including `RRULE`, `EXDATE`, and `RECURRENCE-ID` exceptions) with immediate UI feedback and rollback on error.
- **`VTODO` sidebar & time-blocking:** Manage tasks in a dedicated sidebar and schedule them via the **Time-block** button. Drag-and-drop scheduling is planned for Phase 4.
- **Keyboard-first workflow:** `N` (new event), `T` (jump to today), `D` / `W` / `M` (switch Day / Week / Month views).

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Monorepo** | `pnpm` workspaces (`apps/server`, `apps/web`, `packages/shared`) |
| **Backend** | TypeScript (strict), Node.js 22, Hono |
| **Database & ORM** | SQLite (`better-sqlite3` in WAL mode) + Drizzle ORM |
| **CalDAV & iCalendar** | Typed HTTP/XML CalDAV client + `ical.js` |
| **Validation** | Zod schemas shared across frontend and backend |
| **Frontend** | React, Vite, TypeScript (strict), Tailwind CSS, TanStack Query |
| **Testing** | Vitest (backend & frontend unit tests + live Radicale integration suite) + Playwright (Chromium E2E) |
| **Development** | Docker Compose (`docker-compose.dev.yml`) with Node.js 22 and Radicale |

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
                              ▼
┌────────────────────────────────────────────────────────────┐
│                   Typed CalDAV Client                      │
│         HTTP/XML · Basic Auth · If-Match / If-None-Match   │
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
├── apps/
│   ├── server/                  # Hono REST API, CalDAV client, Sync engine, Drizzle SQLite
│   └── web/                     # React + Vite + Tailwind + TanStack Query frontend
├── packages/
│   └── shared/                  # Zod schemas, API contracts, shared domain types
├── docker/
│   └── radicale/                # Pre-configured Radicale server for local dev & tests
├── docs/
│   └── ARCHITECTURE_PHASE_1.md  # Phase 1 architecture, DB schema, and API contract
├── docker-compose.dev.yml       # Local development stack (Calvora + Radicale)
└── pnpm-workspace.yaml
```

---

## Project Roadmap

- [x] **Phase 1 — Architecture & Contracts:** Monorepo directory layout, Drizzle SQLite schema, REST API contract, and CalDAV sync + lossless `.ics` design (`docs/ARCHITECTURE_PHASE_1.md`).
- [x] **Phase 2 — Backend Foundation & Sync Engine:** Workspace setup, `docker-compose.dev.yml` with Radicale, typed CalDAV client, SQLite cache & sync service, Hono API, and Vitest unit tests.
- [x] **Phase 3 — Frontend Core:** CalDAV login & auto-discovery screen, Week/Day/Month views with IANA timezones, keyboard shortcuts, optimistic updates, conflict resolution UI, and `VTODO` sidebar.
- [x] **Phase 3.5 — Docker & Testing Stabilization:** One-command Docker dev startup, service health checks, auto-provisioned Radicale test calendar, localhost-only dev ports, frontend unit tests, live Radicale integration tests, and Playwright Chromium E2E tests.
- [ ] **Phase 4 — Drag-and-Drop & Production Docker:** Event drag/resize + `VTODO` time-blocking, multi-stage `Dockerfile` (`amd64`/`arm64`), and production `docker-compose.yml`.

---

## Security & Privacy

- **Zero telemetry & zero external CDNs:** No analytics, crash reporters, or external runtime CDN requests. Initial development setup requires network access to pull container images, npm packages, and optional Playwright browser binaries.
- **Credential isolation:** CalDAV passwords are encrypted at rest with AES-256-GCM; raw credentials are never returned to the browser. The local SQLite cache itself stores readable calendar projections and `.ics` payloads, so protect the data volume and backups accordingly.
- **Conflict protection:** Optimistic writes always carry `If-Match: "<etag>"` so external calendar clients are never silently overwritten.
- **Development stack warning:** The fixed `APP_SECRET`, plain-text Radicale test account, and `COOKIE_SECURE=false` in `docker-compose.dev.yml` are strictly for local development on a trusted machine.

---

## License

Released under the [MIT License](LICENSE).
