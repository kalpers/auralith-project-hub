# Phase 22 Completion Report

**Status: approved by the owner, 2026-12-12, after GitHub Actions passed on `7e1e93d`.** The plan was approved as recommended on 2026-12-10 (C1 to C4, D1 to D18, with DCO and the current name). Phase 21 was accepted the same day, so the C1 condition is met: step 1 of the checklist below is done (everything is committed and CI passed, including `production-stack`), and the remaining steps are the owner's. Later fix: the `production-stack` job pulls the stack's public images first, with retries (`70863d6`).

## Summary

Installation and release: a production image, a production Docker Compose stack, an AWS guide, contributor documents, and the checks before going public. No new features for users.

- **Image (D1).** A multi-stage `Dockerfile` on `node:26-trixie-slim`. The image holds Next.js's standalone server, the command-line tools bundled by esbuild into plain `.cjs` files (`migrate`, `db-roles`, `seed`, `create-admin`, `recover-admin`, `backup`) behind one dispatcher (`tools/run.mjs`), the migrations, and the PostgreSQL 17.12 client tools. It runs as user 1000, with the app files owned by root and a read-only root filesystem in Compose. It has no drizzle-kit, tsx, esbuild, TypeScript or test tools, and no npm or corepack. Its health check calls `/api/health`. The image's `THIRD-PARTY-NOTICES.md` holds the package list and 148 license texts. Size: 585 MB.
- **Migrations (D2, D3).** The new `src/db/migrate.ts` applies migrations with drizzle-orm's migrator under a PostgreSQL advisory lock, then sets up the roles. `src/cli/migrate.ts` runs it. The one-shot `migrate` service runs it plus the seed, as the owner, before `web` starts, and `web` never receives the owner's URL. `npm run db:migrate` is unchanged. If `MIGRATION_DATABASE_URL` is missing, the error now says to set it, or to migrate separately and start with `npx next start` (D3).
- **Compose stack (D4 to D8).** `deploy/compose.yml` runs:
  - `proxy` (Caddy 2.11, the only service with published ports);
  - `web`, plus `migrate`, the `tools` service for one-off commands, `postgres` under the `database` profile, and `clamav` under the `clamav` profile.

  Each service lists only the settings it needs, so only `migrate` and `tools` see the owner's password, and only `postgres` sees the superuser's. On first start, `deploy/postgres-init/10-owner.sh` makes the owner a non-superuser with CREATEROLE, owning the database. Other settings: `json-file` logs with rotation, `no-new-privileges`, and `restart: unless-stopped`. The rest is in `deploy/Caddyfile` and `deploy/.env.example`.
- **Release workflow (D10).** `.github/workflows/release.yml` runs on a `v*` tag. It runs the full CI (now also callable with `workflow_call`), checks that the tag matches `package.json`, then builds for amd64 and arm64 and pushes `ghcr.io/<repository>:<version>` and `:latest` with provenance and an SBOM. It hasn't run yet: it first runs when you tag.
- **CI (D13, D14, D18).** New jobs and steps:
  - a `production-stack` job (build the image, `npm run test:release`, the stack's logs on failure, and a Trivy scan that is reported but doesn't fail the build);
  - a `dco` job on pull requests;
  - a license step in `validate`.
- **Docs.**
  - New: `docs/Install-Docker.md`, `docs/Install-AWS.md` and `docs/Upgrading.md`.
  - `docs/Backups.md` gained a "With Docker Compose" section with a systemd timer.
  - New contributor and project files: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `CHANGELOG.md`, issue templates and a pull request template.
- **README (C2, C3, C4, D17).** "(working name)" is removed. In section 2, a Docker image row and a "TLS in production" row with Caddy. In section 3, the proxy is in the diagram, plus a line that the one-shot containers are the command-line tools, not a second server. A note under section 11, and a new section 12, "Installing", that points to the guides.
- **Version (D16).** `package.json` and the lockfile are `1.0.0`; `"private": true` stays.

## Pre-publication review (D14)

| Check | Result |
|---|---|
| gitleaks 8.28.0 over the whole history (48 commits, about 22 MB) | 30 findings, all false positives: 28 lines of the public common-passwords block list (`src/modules/auth/data/common-passwords.json`), and 2 commits holding CI's throwaway `APP_SECRET` (base64 of "ci-only-secret-not-used-anywhere-else"). With `.gitleaks.toml`, which allows exactly those plus this phase's two placeholder secrets: **no leaks**, both over the history and over the working tree. |
| `.env` or key files ever committed | None. Only `.env.example` was ever added. |
| Owner's name in the code | `src/cli/seed-demo-data.ts` used the key "kneale" and `roster.ts` said "like Kneale". Both now say "admin". The `kalpers` GitHub name remains in the image name, links and docs, as the plan intends. |
| Demo domain | `@demo.com` is now `@example.com`. **Effect on your dev database:** demo people made earlier keep their `@demo.com` addresses, and running `npm run demo:seed` again adds seven new `@example.com` people beside them. |
| Third-party branding | Only plain mentions, in demo data for planned import features ("Jira import", "Confluence import"). No logos, colors or copy. |
| Licenses | `npm run licenses` (`src/cli/licenses.ts`, rules in `src/cli/license-rules.ts`, unit-tested): all 197 shipped packages are allowed. They are MIT 128, Apache-2.0 42, LGPL-3.0-or-later 10 (sharp's libvips builds), ISC 7, and a few Apache/LGPL mixes, BSD-3-Clause, CC-BY-4.0 (caniuse-lite data), MIT-0, Unlicense and 0BSD. It writes `THIRD-PARTY-NOTICES.md`, and a unit test fails if the file is out of date. |

## A bug this phase found and fixed (outside the plan)

`applyRoles` (`src/db/roles.ts`, Phase 1) re-stated every attribute when it updated an existing runtime role: `alter role ... nosuperuser nocreatedb noreplication nobypassrls ...`. PostgreSQL lets only a role that *has* SUPERUSER, CREATEDB, REPLICATION or BYPASSRLS name that attribute, even to turn it off.

Development and CI use a superuser owner, so this never showed. In production, with a non-superuser owner (this stack's, or RDS's), the first migration worked and **every later run failed** with "permission denied to alter role". That would have broken every upgrade. The release test's restore step caught it.

The fix: an update now sets only `login nocreaterole noinherit` and the password. It refuses a runtime role that a superuser gave CREATEDB, REPLICATION or BYPASSRLS, with a message saying a superuser must remove them. Creating a role is unchanged. New test: `tests/integration/database/production-roles.test.ts`.

## Validation (real results, PowerShell, 2026-12-10)

| Check | Result |
|---|---|
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run test:unit` | 56 files, **965 passed** |
| `npm run test:integration` | 62 files, **4,912 passed, 1 skipped**, 0 failed (14.5 min, quiet machine) |
| `npm run test:e2e` (CI mode, production build) | **149 passed**, none flaky (32.8 min) |
| `npm run build` | succeeds |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm run test:release` (production stack, D18) | **4 passed** (1.9 min): migrations as a one-shot service; HTTPS through Caddy with HSTS, and HTTP redirected; `create-admin` through `tools`; sign-in with `Secure` and `HttpOnly` cookies; an SBU, project, item and file; the live update in a second browser through the proxy; download; and backup, verify and restore into a fresh stack, with the item and the file back. |
| RDS-like layout on this machine (D12) | Passed. PostgreSQL 17 with TLS and a master that has CREATEROLE and CREATEDB but no superuser, as on RDS. The AWS guide's step 7 SQL ran as written; the stack ran without the `database` profile, with `DATABASE_OPTIONS=?sslmode=require` (every app connection showed `ssl = t`) and `FILE_STORAGE=s3` against the test S3 gateway. `migrate` exited 0 and `/api/health` answered through HTTPS. `create-admin`, backup and verify worked. Restoring onto a dropped and re-created database, then starting again, gave a healthy app with the data back. |
| License check | Passes; `THIRD-PARTY-NOTICES.md` is current. |
| Image scan (Trivy 0.65.0, HIGH and CRITICAL) | **No fixable findings.** The first scan found fixable issues in glibc and libzstd, and 22 in the `tar` inside the base image's npm. The run stage now applies Debian's security updates and removes npm and corepack. What remains: 49 HIGH findings in Debian packages with no fix released yet, and no CRITICAL. CI reports the scan on every push. |
| AWS walk-through (D12) | **Not done.** It needs your AWS account and costs a few dollars. Do it once before tagging v1.0.0, yourself or with me if you allow it. |

A first integration run, made while the image built and Trivy scanned, had 9 failures in 9 files. All were timeouts: 20-second tests, the performance tests, and two 10-second `beforeAll` hooks that create databases. The full rerun on a quiet machine above passed. It also covers the role fix and the two new tests (`production-migrate.test.ts`: drizzle-kit and drizzle-orm give the same schema, history and grants, and two runs at once wait for each other; `production-roles.test.ts`).

gitleaks over each committed path (`src`, `deploy`, `docs`, `tests`, `.github`, `drizzle` and the root files) found no leaks. A scan of the whole folder also reads `node_modules`, `.next` and `.local`, which git ignores, and is not meaningful.

## Deviations and things the plan didn't say

1. **Standalone output only in the image build.** `next.config.ts` sets `output: "standalone"` only when `BUILD_STANDALONE=true`, which the Dockerfile sets. With standalone output, `next start` prints a warning, and CI's browser tests and `npm start` use `next start`.
2. **Base image `node:26-trixie-slim`, not bookworm.** Debian 13 ships PostgreSQL 17's client in its own archive, so no third-party apt repository is needed.
3. **Build-time placeholder settings.** `next build` reads the settings while collecting pages, even though every page renders per request and nothing connects. The Dockerfile passes clearly fake values to that one command only. They are not in the final image.
4. **The tools dispatcher** (`deploy/tools.mjs`) gives commands names such as `backup-verify`. The bundled commands' own usage and "next step" messages still say `npm run ...` (for example, "Run npm run db:migrate next" after a restore). In Compose, the next `up` runs `migrate` by itself, and the guides say so.
5. **`POSTGRES_SUPERUSER_PASSWORD` is optional in Compose**, because Compose reads every service's settings even for profiles that are off. The postgres image itself refuses to start without one.
6. **Code of Conduct contact:** "privately, through the contact options on the maintainer's GitHub profile". Please confirm, or give an address to use.
7. **The image's notices** carry license texts for 148 of 197 packages. The rest are platform builds for systems other than Linux, which the image doesn't hold, or packages that ship no license file. The committed list covers all 197.
8. **`deploy/compose.yml` runs `migrate` on every `up`**, not only when upgrading. It is safe to run again, and an advisory lock keeps two runs from overlapping.
9. **New npm scripts:** `build:tools`, `licenses` and `test:release`.

## Before going public: your checklist (D15)

After you accept Phase 21 and Phase 22:

1. Commit Phase 21's outbox fix and this phase's changes. The Phase 21 files (`dispatch-outbox.ts`, `outbox.test.ts`, `docs/Load-Testing.md`) are left as they were. Wait for CI, including the new `production-stack` job.
2. Optional, but recommended before tagging: the AWS walk-through (`docs/Install-AWS.md`), then take it down.
3. On GitHub, under the repository's settings:
   - **General:** description "Self-hosted, open source work tracking", topics such as `project-management`, `issue-tracker`, `self-hosted`, `nextjs`, `postgresql` and `agpl`.
   - **Branches:** protect `main`, requiring a pull request and the `validate`, `production-stack` and `dco` checks. Decide whether this also applies to you; your direct pushes have no sign-off.
   - **Code security:** private vulnerability reporting, Dependabot alerts and secret scanning (with push protection).
   - **Danger zone:** change visibility to public.
4. Tag `v1.0.0` and push the tag. The release workflow publishes `ghcr.io/kalpers/auralith-project-hub:1.0.0` and `:latest`. Then, in the package's settings, make the package public and link it to the repository.
5. Check `docker pull ghcr.io/kalpers/auralith-project-hub:1.0.0` from a machine that isn't signed in.

Checking the trademark of the name is your call (D17).
