# Calvora v0.2.0 — Improvement & Feature Checklist

Status: [v0.2.0 released on 2027-01-01](https://github.com/Wikus12345yt/calvora/releases/tag/v0.2.0). See the [changelog](../CHANGELOG.md) for user-facing changes and the [contributing guide](../CONTRIBUTING.md) to reproduce the checks.

## Priority 1 — Core UX, compatibility & security

- [x] **HTTP Digest authentication**
  - [x] Parse supported challenges and build Digest headers for MD5, SHA-256, SHA-512-256, session variants, `qop=auth` and legacy servers without `qop`.
  - [x] Handle a `401` challenge, cache negotiation per client, count requests and refresh stale nonces with a bounded retry. Preserve conditional headers and request bodies.
  - [x] Test the RFC example, challenge selection, malformed input, retries and stale nonces.
  - [x] Verify discovery, writes, external edits, sync, search and deletion against Baïkal 0.10.1 with Digest.
- [x] **Connection throttling and expired sessions**
  - [x] Limit `POST /api/auth/connect` to 10 attempts per rolling minute per direct TCP peer per process. Return `429` and `Retry-After` when full.
  - [x] Purge expired sessions on startup, successful login, expired lookup and an hourly sweep. Keep active sessions and cached calendars.
  - [x] Test time-window boundaries, independent peers, forwarded headers and expired tokens.
  - [x] Reset the editor, search state and workspace cache on a session change, including sign-out detected in the background.
- [x] **Background sync**
  - [x] Refresh every two minutes while online and visible, and on return to the tab or network. Apply a 30-second cooldown and skip automatic sync during writes.
  - [x] Keep successful background refreshes quiet. Report new conflicts and avoid repeating the same error until recovery.
  - [x] Serialize sync per account and share equivalent incremental refreshes. Recover interrupted syncs on startup without losing the last success timestamp.
  - [x] Test scheduling, concurrent requests, restart recovery and preservation of unsaved event fields during refresh.
- [x] **Instant search for events and tasks**
  - [x] Share Zod contracts for `GET /api/search?q=...`. Search the authenticated account's cached `events` and `todos` in SQLite, not raw `.ics` files.
  - [x] Match normalized Unicode text in titles, descriptions and event locations. Exclude hidden events; include completed tasks. Limit results to 30 and indicate additional matches.
  - [x] Open search with the toolbar, `/`, `Ctrl+K` or `Cmd+K`. Navigate with arrow keys, Enter and Escape. Open the event on its date or focus the task.
  - [x] Cover account isolation, input validation, search results and mobile navigation in API and browser tests.
  - [x] Refresh an open search after sync only for the current session. Keep the keyboard selection when another result disappears.
  - [x] Verify in Chromium that an expired SQLite session closes the search dialog and a new login starts with an empty query.

## Priority 2 — Documentation & verification

- [x] Update [README](../README.md), [CHANGELOG](../CHANGELOG.md), [SECURITY](../SECURITY.md) and [CONTRIBUTING](../CONTRIBUTING.md). Configure Dependabot.
- [x] Add an isolated Baïkal Digest fixture to the existing Radicale CI workflow.
- [x] Run local type checks, the production dependency audit and the production build.
- [x] Pass 110 automated tests: 68 server and 29 web unit tests, 3 Radicale and 1 Baïkal integration tests, and 9 Chromium E2E tests.
- [x] Smoke-test both Linux images as a non-root user with a read-only root filesystem: SPA, health, cookies, authenticated search, restart recovery, session expiry, re-sync and SQLite integrity. AMD64 ran natively; ARM64 ran under QEMU, not on physical ARM hardware.

## Release gates

- [x] Verify the implementation commit [`a955d5a`](https://github.com/Wikus12345yt/calvora/commit/a955d5a3114832d6682daab6dd7cd53fbef028df) in [GitHub Actions run 53110420052](https://github.com/Wikus12345yt/calvora/actions/runs/53110420052): build, production audit, type checks, unit tests, Radicale and Baïkal integration tests, Chromium E2E and production Docker build passed.
- [x] Obtain release approval, merge the tested implementation into `main` and update README and changelog references.
- [x] Publish `v0.2.0` from `85bff80` after [main CI](https://github.com/Wikus12345yt/calvora/actions/runs/53112623757) and the [tag build](https://github.com/Wikus12345yt/calvora/actions/runs/53112937643) passed.
- [x] Verify public GHCR manifests for `linux/amd64` and `linux/arm64`, including the version and revision labels. At publication, `0.2.0` and `latest` both resolved to `sha256:e4bb1c89af9a1ea63311c5db9a66a1d5837c2c98417ece716e3bb6a1f884532f`.

## Backlog (future v0.3.0+)

- [ ] Calendar creation and rename (`MKCALENDAR` / `PROPPATCH`).
- [ ] `.ics` file import and single-event / calendar export.
- [ ] `VALARM` reminder editor and browser notifications.
- [ ] User preferences: start of week, 12h/24h format, EN/PL localization.
- [ ] Month-view drag-and-drop rescheduling.
- [ ] PWA manifest and installability.
