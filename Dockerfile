FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /workspace
# Native builds can compile SQLite if the prebuilt binding is unavailable.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/* && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages/shared/ packages/shared/
COPY apps/server/ apps/server/
COPY apps/web/ apps/web/
RUN pnpm build \
    && cp -R apps/server/src/db/migrations apps/server/dist/db/ \
    && pnpm --filter @calvora/server deploy --prod /out

# Only SQLite has a native runtime binding. Cross-build without running target binaries.
ARG BUILDARCH
ARG TARGETARCH
RUN mkdir /data && if [ "$BUILDARCH" != "$TARGETARCH" ]; then \
      cd /out/node_modules/better-sqlite3 && rm -rf build && \
      node_modules/.bin/prebuild-install --arch="$TARGETARCH"; \
    fi

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3001 DB_PATH=/data/calvora.db COOKIE_SECURE=true
COPY --from=build --chown=node:node /data/ /data/
COPY --from=build /out/ ./
COPY --from=build /workspace/apps/web/dist/ ./public/
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "Promise.all(['/', '/api/health'].map(async path => { const r = await fetch('http://127.0.0.1:' + process.env.PORT + path); if (!r.ok) process.exit(1); })).catch(() => process.exit(1))"
CMD ["node", "dist/index.js"]
