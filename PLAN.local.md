# Calvora development plan

This is the public, version-controlled backlog for Android, the web app and the server. Checked items are implemented or verified on the development branch, not necessarily released. Future milestones are proposals, not delivery dates. Update the relevant checkboxes and verification notes with each change. Keep credentials, private deployment details and raw test logs out of this file.

**Current baseline:** [v0.4.0](https://github.com/Wikus12345yt/calvora/releases/tag/v0.4.0) is released (includes everything planned for v0.3.0; see [v0.4.0 checklist](docs/TODO_V0_4.md)). Android preview versions (`0.1.0-dev.5`) are independent of server versions. See the [changelog](CHANGELOG.md) for shipped features.

**Next:** complete physical phone testing for Android dev.5 (including reminder delivery, reboot and battery saving) and mobile web / iOS Safari PWA, then start [v0.5.0](#v050--reliability-privacy-and-self-hosting). Keep Calvora lightweight, self-hosted and free of tracking. Preserve third-party iCalendar fields and use conditional writes.

## Native Android — Kotlin and Jetpack Compose

- [x] dev.1: HTTPS sign-in, encrypted session token, 60-day agenda, tasks, event and task editors, English and Polish, light and dark themes.
- [x] dev.2: month navigation, selected-day creation, CalDAV reminders and conflict review with confirmation. CalDAV reminders alone do not deliver Android notifications.
- [x] dev.3: daily, weekly, biweekly, monthly and yearly recurrence, count or no end, date previews. Last local check: 35 tests including 8 Compose and 3 Radicale tests, debug build, signature verification and lint (0 errors, 2 warnings). No physical device coverage yet.

### Device testing and distribution

- [ ] Install fresh and upgrade from the previous APK on a physical phone. Test Android 8 and a current Android version, HTTPS login, session restore, sign-out and revoked sessions.
- [ ] Test small screens, large text, keyboard overlap, rotation, dark mode, TalkBack, Polish and English, touch targets and smooth scrolling.
- [ ] Verify changes from a second client, recurring edits across DST, exceptions, all-day dates, tasks, conflict cancellation, network loss and draft recovery.
- [ ] Check compatibility with the stable server and Baïkal. Review lint warnings, CI results and release signing before distributing a production APK. Keep signing keys outside Git.

### dev.4 — alerts and background sync

- [x] Add opt-in Android notifications, channels and permission handling. Explain denial and provide a settings shortcut. Hide private content on the lock screen by default.
- [x] Schedule local reminders from synced events. Handle recurring exceptions, all-day events, timezone changes and reboot. Document delivery limits.
- [x] Use WorkManager for periodic sync with connectivity constraints, backoff and manual refresh coordination. Show last successful sync and errors.
- [x] Deduplicate alerts, reschedule edits and cancel obsolete work on deletion, account switch, logout or session expiry. Covered by Robolectric on API 26 and 36, not on a device.
- [ ] Test delivery, reboot, permission changes, offline recovery and battery-saving modes on a phone.

### dev.5 — everyday use

- [x] Add hourly day and week views, swipe navigation, search and calendar visibility filters.
- [x] Add preferences, default calendars, event duplication and editing of simple series rules. Unsupported rules are read-only and preserved.
- [ ] Edit rules with weekdays, positions or an end date on Android.
- [x] Improve conflict comparison beyond titles and raw ICS. Keep drafts accessible while reviewing conflicts.

### dev.6 — Android integration

- [ ] Add agenda and task widgets, privacy controls and launcher shortcuts.
- [ ] Add optional offline reading and multiple isolated accounts. Follow the data protection requirements below.

## v0.3.0 — stabilization and release gates

- [x] Calendar creation and renaming, ICS import preview and export, VALARM editing, foreground web notifications, PL/EN, clock and week preferences, month moves and installable PWA without offline mode.
- [x] Mobile web bottom navigation, add action, 14-day event agenda and responsive month grid.
- [x] Regression: rename a five-day daily series from its third occurrence without changing any dates. Default to one occurrence, send changed fields only, confirm series moves and deletions. Preserve DURATION and shift EXDATE, RDATE and recurrence identifiers appropriately.
- [x] Regression: renaming a task due at 15:30 preserves 15:30. Distinguish DATE from DATE-TIME, allow time editing and only remove the due date explicitly.
- [x] Regression: a failed task POST (503) preserves the draft; retry creates one item in the tested case. Late success does not erase newer input. Warn before discarding event edits.
- [x] Basic upgrade from v0.2 on the same test volume: session, stored data and remote writes verified. Earlier incorrect dates are not repaired automatically.
- [x] Extend coverage for series converted between timed and all-day, RDATE, moved exceptions, timezones, alarms and unknown properties. Show example dates before destructive series changes.
- [x] Protect unsaved task edits and in-flight writes across navigation, logout and failed requests. Verify focus, keyboard dismissal, retries after ambiguous network failures and account isolation.
- [x] Reproduce the original series, due-time and draft issues separately on v0.2.0. All three are confirmed there and fixed in v0.3.
- [x] No separate v0.2.1 patch: v0.4.0 contains the fixes.
- [x] Fix narrow-screen timezone truncation.
- [ ] Verify PL/EN layouts, real phone PWA installation and mobile browser behavior.
- [x] Repeat upgrade on a disposable copy with the same application secret. Verify conflicts, exceptions, first sync, SQLite integrity and rollback from backup. Never modify production volumes during testing.
- [x] Verify the AMD64 image on Linux hardware: health, non-root execution, manifest, sign-in, sync, writes and restart against Radicale and Baïkal.
- [x] Verify the ARM64 image on hardware or approved emulation. Check health, non-root execution, manifest, sign-in, sync, writes and restart against Radicale and Baïkal. Verified natively on Raspberry Pi 5 (`aarch64`), including SQLite integrity and `v0.2.0` → `v0.4.0` upgrade.
- [x] Run type checks, builds, unit tests, live integrations, Chromium E2E, Android checks and production dependency audit on the final revision. Review the diff, CI and untested cases.
- [x] Obtain explicit release approval before merging to main, tagging or moving latest. Update versions, README, changelog, upgrade instructions and checklist. Recheck CI after merge.
- [x] Publish GitHub release notes and verify tag CI, public GHCR 0.4.0 and latest digests, both architectures and startup. Record results and remove only disposable QA resources. Published [v0.4.0](https://github.com/Wikus12345yt/calvora/releases/tag/v0.4.0) from `d53b40c` ([tag CI 53286305363](https://github.com/Wikus12345yt/calvora/actions/runs/53286305363)); `0.4.0` and `latest` both resolve to `sha256:85b3423c5f63fd5d60fc1e323478aa70ac0e81f85b28af9c655103b9eee5fb99` (`linux/amd64` + `linux/arm64` verified natively, disposable QA resources cleaned up).

## v0.4.0 — everyday productivity

- [x] Confirm scope and create a focused release checklist in docs. Keep this plan as the cross-platform roadmap.
- [x] Extend Agenda with overdue and current tasks, day groups, week navigation, quick completion, scheduling without dragging and shortcut A.
- [x] Improve touch navigation, gestures and PWA install guidance where supported. Not yet tried on a real phone.
- [x] Compare title, times, location and description side by side, with optional ICS details. Support local, remote, keep both and remote deletion.
- [x] Add ETag-safe undo for deleted tasks and events.
- [x] Build a graphical recurrence editor: intervals, weekdays, last Friday, first working day, count, end date, no end and five-date preview. Preserve unfamiliar rules.
- [x] Edit and delete this and following occurrences. Series that cannot be split safely are refused.
- [x] Duplicate events and move them between calendars. Confirm the target write before deleting the source and recover from partial failure.
- [x] Copy and paste events.
- [x] Calendar ordering, separate event/task defaults and show-only.
- [x] Calendar groups and permission labels.
- [ ] Consider calendar deletion only with explicit approval, export and confirmation.
- [x] Task overdue view, sorting, priority, categories and completion percentage.
- [x] Task reminders. Evaluated subtasks and Kanban: one level of subtasks (RELATED-TO) is worth a later milestone; Kanban is not planned, because VTODO has only four statuses.
- [x] Search by calendar, date, type, status and overdue state, with relevance/date sorting, pagination beyond 30 results and calendar:, after:, type: and status: operators.
- [x] Open the next occurrence in range from a recurring search result.
- [x] Default reminders, 5/10/30-minute snooze, notification history and translated server errors.

## v0.5.0 — reliability, privacy and self-hosting

- [ ] Reconcile export (16 MiB / 10,000 resources) with import (256 KiB / 100 UIDs). Add compatible chunks, ZIP, progress, resume and reports for unsupported or oversized entries. Keep series, exceptions and timezones together. Test export/import round trips.
- [ ] Separate logout from deleting local account data and credentials. Warn about conflicts, revoke sessions and preserve remote data. List devices and support remote sign-out.
- [ ] Production HTTPS, optional read-only mode, configurable throttling, explicit trusted proxies, search privacy in URLs and logs, documented secret rotation.
- [ ] Per-calendar sync diagnostics, visible version and optional privacy-safe Prometheus metrics. Evaluate opt-in ntfy/Gotify with server scheduling and content controls.
- [ ] GHCR Compose without local builds, Nginx/Caddy/Traefik examples, Raspberry Pi, Synology NAS, Unraid and Portainer guides. Automate SQLite backup, restore and upgrade tests.
- [ ] Test Nextcloud first, then ownCloud, SOGo, DAViCal and Synology Calendar. Assess iCloud separately. Claim support only with evidence.
- [ ] Add Firefox and WebKit CI, axe-core, keyboard/focus tests and PL/EN visual regressions across themes and screen sizes. Test external ICS round trips, Europe/US/Asia/Australia timezones, DST and interrupted writes and sync.

## v0.6.0 — planning and offline access

- [ ] Suggest free slots locally without cloud services, using availability, duration, priority and due dates. Allow edits and require confirmation before saving.
- [ ] Recurring tasks, event templates and multiple CalDAV accounts in one view with explicit write targets and account isolation.
- [ ] Start with opt-in read-only offline access, freshness indicators, protected storage and device cleanup. Consider offline editing only after designing a durable queue, retries and ETag conflict handling.

## v1.0.0 — production readiness

- [ ] Stable documented API, verified compatibility matrix, migrations, rollback and tested backup restoration.
- [ ] Benchmark 1,000 / 10,000 / 50,000 events: sync, view loading, search, memory and recurrence expansion. Optimize measured bottlenecks.
- [ ] Complete accessibility and security audits, administrator and user guides, and final clean-install and upgrade verification.
