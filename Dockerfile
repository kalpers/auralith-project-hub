# syntax=docker/dockerfile:1
# The production image (Phase 22 D1): Next.js's self-contained server, the command-line tools as
# plain bundles, the migrations and the PostgreSQL 17 client for backups. No development tools.

ARG NODE_IMAGE=node:26-trixie-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# BUILD_STANDALONE turns on Next.js's `output: "standalone"` (src/config/tooling-env.ts). Every page
# reads the session cookie, so none is rendered at build time and nothing connects to a database,
# but the settings must still parse. These placeholders exist only for this command, never in the image.
RUN BUILD_STANDALONE=true \
    DATABASE_URL=postgresql://build:build@127.0.0.1:1/build \
    APP_BASE_URL=http://127.0.0.1:3200 \
    APP_SECRET=YnVpbGQtdGltZS1wbGFjZWhvbGRlci1uZXZlci11c2VkLWF0LXJ1bnRpbWU= \
    FILE_DIRECTORY=/tmp/build-files \
    npm run build \
 && npm run build:tools \
 && npm run licenses -- --texts THIRD-PARTY-NOTICES.image.md

FROM ${NODE_IMAGE} AS run
# Debian trixie's own PostgreSQL 17 client: pg_dump and pg_restore for backups (Phase 20).
# Debian's security updates too, and no npm or corepack: nothing runs them here, and their own
# dependencies would ship otherwise.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends postgresql-client-17 \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && mkdir -p /data/files /backups \
 && chown node:node /data/files /backups

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3200 \
    POSTGRES_BIN_DIR=/usr/lib/postgresql/17/bin

COPY --from=build --chown=root:root /app/.next/standalone ./
COPY --from=build --chown=root:root /app/.next/static ./.next/static
COPY --from=build --chown=root:root /app/dist/tools ./tools
COPY --from=build --chown=root:root /app/deploy/tools.mjs ./tools/run.mjs
COPY --from=build --chown=root:root /app/drizzle/migrations ./drizzle/migrations
COPY --from=build --chown=root:root /app/package.json /app/LICENSE ./
COPY --from=build --chown=root:root /app/THIRD-PARTY-NOTICES.image.md ./THIRD-PARTY-NOTICES.md

# The app's files are root's and read-only to it. Next.js's cache is a tmpfs in deploy/compose.yml.
USER node
EXPOSE 3200
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3200/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js"]
