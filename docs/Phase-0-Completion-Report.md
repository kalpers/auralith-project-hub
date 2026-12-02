# Phase 0 Completion Report

**Status: accepted by the owner, 2026-12-02. Committed and pushed (`9919db5`).**

## Summary

The project runs one web process against PostgreSQL, with configuration checks, a health endpoint, a plain start page, unit, integration and browser tests, and a CI workflow. There are no product features. The setup is adapted from Auralith Knowledge Hub's Phase 0 (D5), without its collaboration process (D3).

## Environment

Windows 11, Node 26.13.0, npm 12.2.0, Docker 29.8.1, PostgreSQL 17.11 (`postgres:17-alpine`), Chromium from Playwright 1.65.1.

## Policies

- **Names (D1).** Product name, short name and internal name are set once in `src/config/product.ts`. The internal name `auralith_projects` is used for the database, role, Docker project and volume, and the connection-pool key, from the first commit.
- **Ports (D4).** Web 3200 and PostgreSQL 5434, on loopback. Checked against the Knowledge Hub: both products' databases and web servers ran at once and both health endpoints returned `ok`.
- **Test safety.** Test tooling refuses any database not on loopback, with connection options, or with a name not ending in `_test` (`src/config/test-database-url.ts`). Tests recreate `auralith_projects_test`.
- **Secrets.** `.env` is ignored and holds a random local password. Configuration errors name variables, never values. CI uses throwaway credentials for its own service container.

## Architectural decisions

As approved in `docs/Phase-0-Implementation-Plan.md`, D1 to D7. Nothing was decided beyond them.

## Migrations

None. `drizzle/migrations/meta/_journal.json` is empty; tables start in Phase 1.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file, after removing `node_modules` | Passed |
| Compose reports PostgreSQL healthy | Passed |
| Data survives `docker compose down` and `up` (probe table, then removed) | Passed |
| Knowledge Hub runs alongside (both health endpoints `ok` at once) | Passed |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 12 passed |
| `npm run test:integration` | 2 passed |
| `npm run build` | Passed |
| `npm run test:e2e` against `next dev` | 2 passed |
| `npm run test:e2e` with `CI=1` against the production build | 2 passed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| No secret in files to be committed (searched for the local password) | None found |
| CI | Not run: no GitHub remote yet |

`npm audit` including development packages reports 4 moderate findings, all in the `esbuild` that `drizzle-kit` bundles. They're in development tools only, not in the running app. No fix was forced.

## Tests executed

- **Unit** (`src/config/env.test.ts`): valid configuration with defaults; missing and malformed values refused; values never appear in errors; test-database safety accepts loopback `_test` databases and refuses remote, non-test and redirected ones.
- **Integration** (`tests/integration/database/database-connection.test.ts`): a query through the database layer reaches the `_test` database; health reports up and down correctly.
- **Browser** (`tests/e2e/start-page.spec.ts`): the start page shows the product name and a healthy database; the health endpoint shows only its status.

## Files changed

New: `package.json` (replacing the stub), `package-lock.json`, `.nvmrc`, `.env.example`, `docker-compose.yml`, `.github/workflows/ci.yml`, `AGENTS.md` (written by `next dev`), `drizzle.config.ts`, `drizzle/migrations/meta/_journal.json`, `eslint.config.mjs`, `next.config.ts`, `playwright.config.ts`, `postcss.config.mjs`, `tsconfig.json`, `vitest.config.mts`, `src/app/` (layout, start page, styles, health route), `src/config/` (env, product, test-database safety, tooling), `src/db/`, `src/infrastructure/health/`, `tests/`.

Changed: the planning documents, to record the owner's approval on 2026-12-02.

## Risks

None new. No risks recorded in `docs/accepted-risks.md`.

## Remaining issues

- CI can't run until the private GitHub repository is created, which needs the owner's approval (D7).
- Phase 0 isn't committed yet; that waits for the owner's review.

## Next-phase readiness

Ready for Phase 1 (database foundation, ported from the Knowledge Hub). Its plan should decide which later fixes to the Knowledge Hub's Phase 1 to bring in at once, such as its separate owner and runtime database roles (added there in Phase 17).
