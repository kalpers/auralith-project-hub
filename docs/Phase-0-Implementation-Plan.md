# Phase 0: Project Bootstrap Implementation Plan

**Status: draft for owner review, 2026-12-02.** Needs the product name and the reuse decision from `Project-Decisions.md` first.

## Purpose

Create a clean, testable foundation that runs the web process against PostgreSQL, with no product features. Read `README.md`, `CLAUDE.md` and this plan first.

## Decisions for the owner

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Product name and internal name? | **Auralith Project Hub**, short name **Auralith Projects**, set in `src/config/product.ts`. Internal name **`auralith_projects`** for the database, roles, Docker project, cookie and key labels, fixed from the first commit. | The Knowledge Hub renamed twice and left internal names behind, which later needed a fresh database. Settling both now avoids that. |
| D2 | Runtime? | **Node 26**, pinned in `.nvmrc`. | Matches the Knowledge Hub; 26.13.0 is installed here. |
| D3 | How many processes? | **One web process.** No collaboration process. | Live updates use server-sent events from the web process (`README.md` 3). |
| D4 | Local ports? | Web **3200**, PostgreSQL **5434**, all on loopback. | The Knowledge Hub uses 3100, 3101 and 5433, so both products can run side by side. |
| D5 | Start from the Knowledge Hub's Phase 0? | **Yes.** Copy and adapt its configuration, database layer, health check, test helpers, Vitest and Playwright setup, ESLint and CI workflow, minus everything for the collaboration process. | Proven on this machine and in CI; Phase 0 becomes an adaptation and retest. |
| D6 | Live-update proof in Phase 0? | **No.** The stream comes with its first use in Phase 5. | Phase 0 installs only what it uses. |
| D7 | Git? | **Initialize a local repository** with the AGPL-3.0 `LICENSE`. Creating the private GitHub repository is a separate step needing owner approval. | CI can't run until the remote exists. |

## Package versions

Taken from the Knowledge Hub's lock file, which passed its checks on 2026-11-24. Recheck versions and licenses on the npm registry when installing.

| Package | Version | License |
|---|---|---|
| `next`, `eslint-config-next` | 16.4.6 | MIT |
| `react`, `react-dom` | 19.3.1 | MIT |
| `drizzle-orm` / `drizzle-kit` | 0.45.4 / 0.31.11 | Apache-2.0 / MIT |
| `postgres` | 4.1.1 | Unlicense |
| `zod` | 4.6.7 | MIT |
| `tailwindcss` | 4.3.5 | MIT |
| `typescript` | 6.0.3 | Apache-2.0 |
| `vitest` | 5.1.1 | MIT |
| `@playwright/test` | 1.65.1 | Apache-2.0 |
| `tsx` | 4.23.15 | MIT |

Auth.js, Tiptap and the drag-and-drop library are chosen in the phases that use them.

## In scope

1. Next.js, React, TypeScript, Tailwind, ESLint, `src/` and the `@/` alias. Replace the stub `package.json`.
2. Exact dependency versions, `package-lock.json`, `.nvmrc`, `engines`.
3. `docker-compose.yml`: PostgreSQL 17 with a health check and a named volume.
4. `src/config/`: Zod-validated environment, `.env.example`, ignored `.env`.
5. `src/db/` and `drizzle.config.ts`. No tables.
6. A health endpoint exposing no internal details.
7. A plain start page showing the product name and health.
8. Vitest (unit, integration) and Playwright.
9. GitHub Actions workflow.
10. `AGENTS.md` as written by `next dev`.

## Out of scope

Sign-in, tables, permissions, projects, work items, live updates, files, AWS, and empty placeholder folders.

## Scripts

`dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:unit`, `test:integration`, `test:e2e`, `db:generate`, `db:migrate`.

## Tests

- **Unit:** configuration accepts valid values and refuses missing or malformed ones.
- **Integration:** `SELECT 1` through the database layer.
- **Browser:** the start page shows the product name and a healthy database.

Integration tests use `TEST_DATABASE_URL`, an isolated `auralith_projects_test` database. Test tooling refuses a database that isn't on loopback or whose name doesn't end in `_test`.

## Validation checklist

- [ ] `npm ci` from a clean checkout
- [ ] Compose reports PostgreSQL healthy, and data survives `docker compose down`
- [ ] The Knowledge Hub's containers and dev server still run alongside
- [ ] Lint, typecheck, unit, integration, browser tests and build pass
- [ ] `npm audit --omit=dev` is clean
- [ ] No secret is in the repository
- [ ] CI passes once a remote exists, otherwise reported as not run

## Required Phase Completion Report

`docs/Phase-0-Completion-Report.md`: Summary, Environment, Policies, Architectural decisions, Migrations, Validation results, Tests executed, Files changed, Risks, Remaining issues, Next-phase readiness.
