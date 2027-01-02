# Contributing to Calvora

Thanks for your interest in contributing to Calvora.

## Local Development

The fastest way to run Calvora locally is with Docker Compose (includes a disposable Radicale server, hot-reloading Hono API, and Vite):

```sh
docker compose -f docker-compose.dev.yml up --wait
```

To also start the disposable Baïkal Digest fixture used by integration tests:

```sh
docker compose -f docker-compose.dev.yml -f docker-compose.baikal.yml up -d --wait
```

## Running Checks

Run checks inside the development container before opening a pull request:

```sh
docker compose -f docker-compose.dev.yml exec -T server pnpm audit --prod
docker compose -f docker-compose.dev.yml exec -T server pnpm typecheck
docker compose -f docker-compose.dev.yml exec -T server pnpm test
docker compose -f docker-compose.dev.yml -f docker-compose.baikal.yml exec -T server pnpm test:integration
docker compose -f docker-compose.dev.yml exec -T server pnpm build
```

For browser E2E tests (install Chromium once per container):

```sh
docker compose -f docker-compose.dev.yml exec -T server pnpm --filter @calvora/web exec playwright install --with-deps --only-shell chromium
docker compose -f docker-compose.dev.yml exec -T server pnpm test:e2e
```

For the Android preview client (`apps/android`, requires JDK 21 and Android SDK with `ANDROID_HOME` set):

```sh
cd apps/android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

## Guidelines

- Keep the architecture one-way: `CalDAV Client -> Sync & Cache Service -> REST API -> UI`.
- Preserve unknown iCalendar properties by mutating parsed `.ics` components with `ical.js` rather than regenerating `.ics` from indexed columns.
- Share request/response contracts via Zod schemas in `packages/shared`.
- Never introduce external runtime CDNs or telemetry.
- Keep pull requests focused, include tests for behavior changes, and update `README.md` or `CHANGELOG.md` when user-facing behavior changes.
