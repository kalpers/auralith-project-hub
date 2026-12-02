# Phase 1 Completion Report

**Status: accepted by the owner, 2026-12-02. Committed and pushed (`698ded3`); CI passed.**

## Summary

The database foundation is in place: five tables, transactions, optimistic concurrency, errors, JSON logging, the outbox, idempotency, the append-only audit table, batched background jobs, owner and runtime database roles, and a seed command. C1 to C3 and D1 to D20 were built as approved, with the differences listed under Architectural decisions. There are no new screens and no new packages.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. Dependency versions are unchanged from Phase 0.

## Policies

- **Two database roles (D5, D6).** `auralith_projects_owner` owns the schema and runs migrations and `db:roles`. `auralith_projects_runtime` is used by the web process, seeds and tests. It isn't a superuser, can't create anything or truncate, has only `SELECT` and `INSERT` on `audit_events`, and can't read Drizzle's migration bookkeeping. `npm run db:migrate` migrates, then applies the role and its grants. The runtime password is sent to PostgreSQL as a SCRAM verifier, never in plain text.
- **Audit rows** refuse `UPDATE`, `DELETE` and `TRUNCATE` through triggers, even for the owner and through a cascading truncate. Details are validated against a strict schema per event. The only event so far is `organization.created`.
- **Logs** hold allow-listed fields only. Error messages, SQL, parameters and PostgreSQL detail text are never written. Request, event and job IDs must look like UUIDs, and event and kind names like names, or they are written as `unreadable`.
- **Errors** use the `README.md` 9 format, with one fixed message per code, so hidden and missing can't differ.
- **Background jobs** take input with IDs and small values only, validated per kind. The caller authorizes before queueing, and each step must recheck the requester's access (D16). Nothing in Phase 1 queues a real job.

## Architectural decisions

As approved in `docs/Phase-1-Implementation-Plan.md`. Details decided while building:

- **Background job states.** `queued` means waiting for its next batch, whether the first one, a retry after a failed batch, or after giving way to other jobs. A job keeps its cursor while queued.
- **Job failures.** A failed batch rolls back alone. After 5 failed attempts at one batch, the job is `failed`; a committed batch resets the count. A runner that dies mid-batch counts as a failed attempt when another runner takes over the expired lease, so a batch that keeps crashing the process still ends as `failed` (`lease_expired`).
- **Errors that end a job at once.** An unknown kind, stored input or cursor that fail their schema, or a step returning an invalid cursor or result. Any other error from a step is retried, including a Zod error thrown inside the step.
- **Turns.** A runner keeps a job for up to 20 batches or 10 seconds, then puts it at the back of the queue, so a long job doesn't hold up others (tested).
- **Cancelling.** A waiting job is cancelled at once. A running job stops before its next batch, keeping the batches already done.
- **Health check.** The start page and health route call the health check without importing `@/db`. It uses the shared connection pool rather than a connection of its own. That is what the Knowledge Hub does today, and it meets the D20 lint rule.
- **Configuration errors** carry the names of invalid variables, so the logger can name them without their values. Ported from the Knowledge Hub's Phase 1; my plan didn't list it.

## Migrations

| Migration | Contents |
|---|---|
| `0000_foundation` | `organizations`, `audit_events`, `outbox_events`, `idempotency_keys`, `background_jobs`, with their checks, foreign keys to `organizations` and indexes. Generated. |
| `0001_audit-append-only` | The append-only function and its two triggers. Custom SQL (C2), the same as the Knowledge Hub's. |

Both were reviewed and applied to the development and test databases. `db:generate` reports no changes.

## Local database

As approved in D6: the local database held no tables (checked before removal), so its volume was removed and recreated with `auralith_projects_owner`. Both roles got new random passwords, because the old `.env` also held the old password in a comment line. `.env` stays ignored by git.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed (402 packages) |
| `npm run lint` | Passed, no warnings |
| Lint rules catch a violation | Both confirmed: `@/db` imported in a page, and `process.env` outside `src/config/`. The test files were then removed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 47 passed (8 files) |
| `npm run test:integration`, as the runtime role | 85 passed (7 files), twice: before and after `npm ci` |
| `npm run build` | Passed |
| `npm run test:e2e` against `next dev` | 2 passed |
| `npm run test:e2e` with `CI=1` against the production build | 2 passed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `db:migrate` twice on the development database | Passed. Both runs said "Updated the runtime role": roles belong to the whole PostgreSQL server, and the integration tests had already created it |
| `db:seed` twice | First "Organization created", then "Organization already exists". One organization and one audit row |
| Runtime role on the development database | Not a superuser, can't create databases or roles. Only `INSERT` and `SELECT` on `audit_events` |
| `db:generate` | No schema changes |
| Migration SQL reviewed | Yes |
| Local passwords in any file git would add | None found. `.env` is ignored |
| CI | Passed on `698ded3`, as reported by the owner, 2026-12-02. The workflow now uses both roles, checks that migrations match the schema, and migrates and seeds before the tests |

Tests ran in PowerShell.

## Tests executed

**Unit**
- Configuration: the owner's URLs are checked, and an empty one counts as unset.
- Error responses for every code; a validation error doesn't reveal field names; an unknown error reveals nothing and is logged once.
- Logger: a Drizzle error holding a secret in its message, SQL, parameters, detail and cause; messages that look like stack frames; unsafe codes and unknown fields; malformed IDs and names.
- Request hashes ignore key order and refuse values that aren't plain JSON.
- Audit and outbox schemas refuse unknown events and fields.
- Job kinds: unknown kinds (including `toString` and `__proto__`), invalid input, cursors and results, without the refused value in the error; retry delays.
- Outbox retry delays; the SCRAM verifier.

**Integration (PostgreSQL, as the runtime role)**
- Migrations apply to an empty database, and a second run changes nothing. Seeding twice, and twice at once, leaves one organization and one audit row.
- Constraints: a second organization; invalid audit, outbox and job states; mismatched actor, lease and finish columns; negative counts.
- Audit rows refuse update, delete, truncate and cascading truncate, even for the owner. The runtime role can't update, delete or truncate audit rows, truncate other tables, disable or drop a trigger, create a table or function, skip triggers or read migration bookkeeping. It can read and add audit rows, and owns nothing.
- A change, audit row, outbox event, queued job and idempotency key commit together and roll back together.
- Deadlock retried; three attempts at most; other errors not retried; nested transactions and outbox delivery inside a transaction refused; a plain database isn't accepted as a transaction.
- Optimistic concurrency: one of two simultaneous updates gets a conflict.
- Outbox: delivered once after commit, outside any transaction; never to two dispatchers; an expired lease is taken over and the old holder's result refused; retries, final failure, an event whose last delivery crashed; invalid payloads; cleanup of old delivered events only.
- Idempotency: simultaneous repeats run once; different input conflicts; actors and operations don't share keys; permission rechecked before a stored result; a failed command can be retried; results must be IDs; an expired key is reused and cleaned up.
- Background jobs, on a table of 1,000 test rows that records how often each row was touched:
  - runs in 10 batches, each in its own transaction, and every row is touched exactly once;
  - a job queued in a rolled-back transaction never runs; invalid input is refused when queueing;
  - after a simulated crash, another runner takes over from the saved cursor, the old runner can save nothing, and no row is touched twice or missed;
  - a failing batch rolls back alone, waits and is retried; after 5 failures the job fails with earlier batches kept;
  - a batch that keeps crashing the process ends as failed;
  - an unknown kind, invalid stored input or invalid cursor fail at once; a step's own validation error is retried;
  - three runners never run one job at once;
  - a long job gives way so a second job finishes first;
  - cancelling stops a waiting job at once and a running job between batches;
  - running jobs inside a transaction is refused; cleanup removes only old succeeded and cancelled jobs.

**Browser**
- The existing start page tests pass against the migrated test database, as the runtime role.

## Files changed

New: `src/db/schema/` (five tables), `src/db/roles.ts` and its test, `src/db/seed.ts`, `src/cli/db-roles.ts`, `src/infrastructure/` (`errors`, `idempotency`, `jobs`, `logging`, `outbox`, `transactions`), `src/modules/auditing/`, `src/modules/organization/`, `drizzle/migrations/` (two migrations and snapshots), `tests/helpers/owner-database.ts`, `tests/helpers/organization.ts`, six integration test files, `docs/Phase-1-Implementation-Plan.md`, this report.

Changed: `src/config/env.ts`, `src/config/tooling-env.ts` and the configuration test, `src/infrastructure/health/check-health.ts`, `src/app/page.tsx`, `src/app/api/health/route.ts`, `tests/helpers/` (test database set up as the owner, then used as the runtime role), `drizzle.config.ts`, `eslint.config.mjs`, `vitest.config.mts` (20-second test timeout), `package.json` (`db:migrate`, `db:roles`, `db:seed`), `.env.example`, the CI workflow, `README.md` 8 and 11, the roadmap row for Phase 1, `docs/accepted-risks.md` (DEV-001), and the status line of the Phase 0 report.

## Risks

- **DEV-001** recorded as approved: 4 moderate findings in the `esbuild` that `drizzle-kit` bundles, in development tools only.
- The owner role is a PostgreSQL superuser (the container's first user), so someone with its password can still switch off the audit triggers on purpose. The application never connects as the owner.
- The logger can't check that a caller's message is fixed text. That relies on review.
- Job steps must make no network calls and must recheck access themselves. Nothing enforces either yet; each phase that adds a job kind must test both.

## Remaining issues

- Nothing runs the outbox dispatcher, the job runner or the cleanup functions yet. Phase 2 starts them in the web process (D10, D18).
- `db:migrate` uses `drizzle-kit`, a development dependency. Phase 22 needs a production migration runner.
- Integration tests leave an extra local database, `auralith_projects_seed_test`, which each run recreates.
- Whether the repository is private couldn't be checked; the GitHub CLI isn't installed.
- Node prints uncaught errors itself, bypassing the logger. The Phase 2 worker must catch its own errors.

## Next-phase readiness

Ready to plan Phase 2 (organization, accounts and sign-in) after owner review. Phase 2 must start the outbox worker and job runner in the web process, schedule the cleanup functions, add foreign keys from `actor_user_id` and `requested_by_user_id` to users, create one-time links at delivery rather than storing tokens in the outbox, and raise the Knowledge Hub's ADMIN-001 (impersonation by an organization admin) for a decision here.
