# Calvora

> **"Immich for Calendar"** — A lightweight, open-source, self-hosted CalDAV web client with modern UX (inspired by Google Calendar & Morgen), zero telemetry, zero external CDNs, and zero vendor lock-in.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Phase: 1 - Architecture](https://img.shields.io/badge/Phase-1%20Architecture-informational)](docs/ARCHITECTURE_PHASE_1.md)
[![Docker: amd64 | arm64](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED)](#project-roadmap)

---

## Why Calvora?

Self-hosters running lightweight, rock-solid CalDAV servers like **Radicale** or **Baikal** often have to choose between heavyweight groupware suites (such as Nextcloud) just to get a responsive web UI, or dated web clients lacking optimistic updates, keyboard shortcuts, and `VTODO` time-blocking.

**Calvora** bridges that gap:

- **Your CalDAV server is always the source of truth.** Calendars, `VEVENT` events, and `VTODO` tasks always live on your CalDAV server (Radicale, Baikal, or any RFC 4791-compliant server).
- **Local SQLite cache for instant UX.** Calvora maintains an indexed SQLite cache alongside verbatim `.ics` payloads so date-range queries are sub-millisecond and UI interactions feel instantaneous via optimistic updates and background sync.
- **Lossless iCalendar round-tripping.** Unknown `X-*` properties, `VALARM`, `ATTENDEE`, `VTIMEZONE`, and `RECURRENCE-ID` overrides written by Apple Calendar, Thunderbird, or DAVx5 are preserved intact on every edit.
- **Single lightweight container.** Designed to deploy as one multi-architecture Docker image (`linux/amd64`, `linux/arm64`) with zero telemetry and zero external CDN requests.

---

## Key Capabilities

### 1. CalDAV Connectivity & Security
- **Auto-discovery (`PROPFIND`):** Connect using a CalDAV server URL, username, and password; automatically resolves current-user-principal and `calendar-home-set`.
- **Encrypted credentials at rest:** CalDAV passwords are encrypted in SQLite using **AES-256-GCM** with an HKDF-derived key from `APP_SECRET` and per-record random 96-bit IVs.
- **Hardened backend sessions:** Browser clients authenticate through opaque random tokens stored in `HttpOnly`, `SameSite=Lax` cookies (only SHA-256 digests are persisted in SQLite).

### 2. Incremental Sync Engine & SQLite Cache
- **Incremental sync:** Uses `DAV:sync-token` (RFC 6578) where supported, with automatic fallback to `cs:getctag` + `DAV:getetag` diffing for full Radicale & Baikal compatibility.
- **Dual storage model:** Stores raw `.ics` payloads verbatim in `calendar_objects` while indexing normalized UTC bounds and recurrence metadata (`start_at_utc`, `end_at_utc`, `rrule`, `recurrence_until_utc`) in dedicated tables.
- **Optimistic concurrency control:** Writes send `PUT` with `If-Match: "<etag>"` (and `If-None-Match: *` on creation), surfacing `412 Precondition Failed` conflicts cleanly rather than silently overwriting remote edits.

### 3. Modern Calendar & Time-Blocking UI
- **Week (default), Day, and Month views** with full IANA timezone awareness.
- **Optimistic mutations:** Create, edit, resize, move, and delete events (including `RRULE`, `EXDATE`, and `RECURRENCE-ID` exceptions) with immediate UI feedback and background CalDAV sync.
- **`VTODO` sidebar & time-blocking:** Manage tasks in a dedicated sidebar and drag tasks directly onto the time grid to block time.
- **Keyboard-first workflow:** `N` (new event), `T` (jump to today), `D` / `W` / `M` (switch Day / Week / Month views).

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Monorepo** | `pnpm` workspaces (`apps/server`, `apps/web`, `packages/shared`) |
| **Backend** | TypeScript (strict), Node.js 22, Hono |
| **Database & ORM** | SQLite (`better-sqlite3` in WAL mode) + Drizzle ORM |
| **CalDAV & iCalendar** | Typed HTTP/XML CalDAV client + `ical.js` + `rrule` |
| **Validation** | Zod schemas shared across frontend and backend |
| **Frontend** | React, Vite, TypeScript (strict), Tailwind CSS, TanStack Query |
| **Testing** | Vitest (unit tests + Radicale integration suite) |
| **Deployment** | Multi-stage Docker (`linux/amd64`, `linux/arm64`) + Docker Compose |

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
│   SQLite (Drizzle) · ical.js / rrule · ETag Conflicts     │
└─────────────────────────────┬──────────────────────────────┘
                              │ PROPFIND / REPORT / PUT / DELETE
                              ▼
┌────────────────────────────────────────────────────────────┐
│                   Typed CalDAV Client                      │
│        HTTP/XML · Basic/Bearer · If-Match / If-None-Match  │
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
│   ├── radicale/                # Pre-configured Radicale server for local dev & tests
│   └── Dockerfile               # Multi-stage production container (amd64 / arm64)
├── docs/
│   └── ARCHITECTURE_PHASE_1.md  # Phase 1 architecture, DB schema, and API contract
├── docker-compose.dev.yml       # Local development stack (Calvora + Radicale)
├── docker-compose.yml           # Single-container production deployment
└── pnpm-workspace.yaml
```

---

## Project Roadmap

- [x] **Phase 1 — Architecture & Contracts:** Monorepo directory layout, Drizzle SQLite schema, REST API contract, and CalDAV sync + lossless `.ics` design (`docs/ARCHITECTURE_PHASE_1.md`).
- [ ] **Phase 2 — Backend Foundation & Sync Engine:** Workspace setup, `docker-compose.dev.yml` with Radicale, typed CalDAV client, SQLite cache & sync service, and Vitest test suite.
- [ ] **Phase 3 — Frontend Core:** CalDAV login & auto-discovery screen, Week/Day/Month views with IANA timezones, keyboard shortcuts, and `VTODO` sidebar.
- [ ] **Phase 4 — Drag-and-Drop & Production Docker:** Event drag/resize + `VTODO` time-blocking, multi-stage `Dockerfile` (`amd64`/`arm64`), and production `docker-compose.yml`.

---

## Security & Privacy Guarantees

- **Zero telemetry:** No analytics, crash reporters, or outbound calls other than your configured CalDAV server.
- **Zero external CDNs:** All fonts, icons, and assets are bundled directly into the container.
- **Credential isolation:** Encrypted with AES-256-GCM; raw credentials are never returned to the browser.
- **Conflict protection:** Optimistic writes always carry `If-Match: "<etag>"` so external calendar clients are never silently overwritten.

---

## License

Released under the [MIT License](LICENSE).
