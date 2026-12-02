# Phase 1: Database Foundation Implementation Plan

**Status: approved by the owner as recommended, 2026-12-02 (C1 to C3, D1 to D20, and DEV-001).**

## Purpose

Build the shared database pieces every later phase uses: conventions, transactions, optimistic concurrency, errors, logging, outbox, idempotency, the audit table (16.3, table only), batched background jobs (`README.md` 7.7) and seeds. No screens and no product features. This phase is a port of the Knowledge Hub's Phase 1, plus fixes the Knowledge Hub made to the same code later, plus background jobs, which the Knowledge Hub never had as a shared piece.

## Starting state, checked 2026-12-02

- Branch `main`, clean, level with `origin/main` (`https://github.com/kalpers/auralith-project-hub`). Phase 0 is committed (`9919db5`), but its report still says "awaiting owner review".
- No tables. `drizzle/migrations/meta/_journal.json` is empty. `src/db/schema/index.ts` exports nothing.
- The database user `auralith_projects_app` is the PostgreSQL superuser the container created (see D5, D6). The local database holds no data.
- Test tooling recreates `auralith_projects_test` but doesn't run migrations.
- `process.env` is read only in `src/config/`, but nothing enforces it.
- The start page imports `@/db` directly. The Knowledge Hub's Phase 1 lint rule caught the same thing (see D20).
- The GitHub CLI isn't installed here, so whether CI ran on the push and whether the repository is private couldn't be checked.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | `README.md` 8 requires `organization_id` on organization-owned tables, and Phase 1 includes seeds, but the roadmap puts the organization in Phase 2. | **Create a minimal `organizations` table now** (name only) and note it in the roadmap. Settings wait for Phase 2. | Audit, outbox, idempotency and job rows need a real organization to refer to. The Knowledge Hub made the same call. |
| C2 | `README.md` 8 says "generated, reviewed migrations only"; `CLAUDE.md` already allows `drizzle-kit generate --custom` for SQL Drizzle can't express, which the audit triggers need. | **Add the `--custom` clarification to `README.md` 8** so the two agree. | No change in practice; the contract should say what `CLAUDE.md` says. |
| C3 | The audit log is append-only (16.3, `README.md` 7.2), but Phase 20 lists "retention". | **No deletion path now.** The Phase 20 plan must ask before adding one. | No approved exception covers audit rows. |

## Decisions for the owner

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Where does code go? | **`src/modules/organization` and `src/modules/auditing`; `src/infrastructure/` for transactions, outbox, idempotency, jobs, errors and logging.** One table per file in `src/db/schema/`. | Same as the Knowledge Hub. These pieces are plumbing without business rules. |
| D2 | UUID version? | **Version 4, from `gen_random_uuid()`.** | Built into PostgreSQL 17; version 7's benefit is small at 100 users. |
| D3 | One organization per installation? | **Enforced by a unique constraint on a fixed `singleton` column.** | Application checks alone can race. |
| D4 | How do transactions work? | **Port `withTransaction`: it passes a transaction object, and the audit, outbox, idempotency and job functions accept nothing else.** Read committed, up to 3 attempts on serialization failures and deadlocks, nested calls refused at run time. Port `updateVersioned` for optimistic concurrency (`README.md` 7.6). | The type system stops an audit or outbox write outside a transaction. Retrying is safe because nothing outside the database happens inside one. |
| D5 | How is the audit table append-only? | **Triggers refuse `UPDATE`, `DELETE` and `TRUNCATE`, and two database roles from the start** (brought forward from the Knowledge Hub's Phase 17): `auralith_projects_owner` owns the schema and runs migrations; `auralith_projects_runtime` is used by the web process, seeds and tests. The runtime role is not a superuser, can't create anything, can't truncate, and has only `SELECT` and `INSERT` on `audit_events`. | Triggers stop mistakes; the runtime role stops even a bug from switching them off. The Knowledge Hub added this in Phase 17 and had to move a live database and rework six test files. Now it costs almost nothing. |
| D6 | How are the roles set up? | **Port `npm run db:roles`, idempotent, run by `db:migrate` after migrating**, using a new `MIGRATION_DATABASE_URL` (and `TEST_MIGRATION_DATABASE_URL`). The password is sent as a SCRAM verifier, never in plain text. `.env.example`, Compose and CI set `POSTGRES_USER=auralith_projects_owner`. **Your local database is empty, so I'd remove its volume and recreate it with the new owner**, rather than migrate it. Integration and browser tests recreate the test database as the owner, migrate, apply roles, then connect as the runtime role. | Role passwords can't go in migrations, and re-running after each migration covers new tables. Removing the volume deletes nothing of value; I'll confirm it is empty first. |
| D7 | What can an audit row hold? | **IDs and a small detail object validated by a strict schema per event**, refusing unknown fields. No names, titles, summaries, descriptions or comments. | 16.3 hides restricted titles and forbids descriptions and comments. Names and titles are looked up when the log is viewed (Phase 20). |
| D8 | User and SBU columns before those tables exist? | **`actor_user_id` now, without a foreign key; Phase 2 adds it.** `sbu_id` comes in Phase 4 with SBUs. | Only system rows can exist before Phase 2, so adding the key then is safe. |
| D9 | How does the outbox deliver? | **Port the Knowledge Hub's dispatcher as it stands after its Phase 18**: claim with `FOR UPDATE SKIP LOCKED` and a 5-minute lease, commit, deliver outside any transaction, record the result only if the lease still matches. At least once, unordered, so handlers must tolerate repeats by event ID. 8 attempts with increasing delay, then `failed`. A claim can be limited to some events, so several claims can run side by side and a slow mail server holds up nothing else. | Keeps network calls out of transactions and recovers from a crash mid-delivery. The event filter is the Knowledge Hub's load-test fix (its Phase 18 A3). |
| D10 | Where do the outbox worker and job runner run? | **Build and test both now; start them in the web process in Phase 2**, with the first outbox handler (email). | Nothing is sent or run in Phase 1. Starting them needs Next.js startup code, best added with a real need, as the Knowledge Hub did. `README.md` 3 already places them in the web process. |
| D11 | How do idempotency keys work? | **Port as is: unique per organization, actor, operation and key, claimed in the command's own transaction.** A repeat with the same input returns the stored result; with different input, a conflict. Results hold IDs only; input is stored as a SHA-256 hash; keys expire after 24 hours; permission is checked again before a stored result is returned. | A failed command rolls back its claim and can be retried. A simultaneous repeat waits, then gets the same result. |
| D12 | What may be logged? | **Allow-listed fields only. For errors: type, code, request ID, PostgreSQL error code, constraint name and stack frames. Never a message, SQL, parameters or PostgreSQL detail text.** | Database error messages contain row values, and stack traces begin with the message. |
| D13 | Error format? | **Exactly `README.md` 9.** Codes: `validation_failed`, `unauthenticated`, `forbidden`, `not_found`, `conflict`, `internal_error`, each with one fixed message. The server makes the request ID and ignores any sent by the client. Hidden and missing items both use `not_found`. | One message per code means hidden and missing can't differ. The health response keeps its own format. |
| D14 | How do background jobs work? | **A `background_jobs` table and a runner, new for this product.** A job has a kind, input (IDs only) and a cursor. The runner claims a due job with `SKIP LOCKED` and a lease, then runs one batch per transaction: the kind's step does its work, and the new cursor and counts are saved **in the same transaction**, only if the lease still matches. A crash loses at most the batch in progress, which runs again from the saved cursor. After a few batches, or 10 seconds, the runner releases the job so others get a turn. | `README.md` 7.7 asks for batched, resumable jobs with one transaction per batch. Saving the cursor with the batch's work makes each batch happen exactly once, which the outbox (at least once, outside transactions) can't give. The Knowledge Hub's one-transaction copy held locks for minutes; this shape prevents that. |
| D15 | Job states and failures? | **`queued`, `running`, `succeeded`, `failed`, `cancelled`.** A failing batch rolls back alone and is retried with increasing delay, up to 5 times, then the job is `failed` with an error code. Batches already done stay done. Cancelling takes effect between batches. Each kind declares Zod schemas for input, cursor and result; an unknown kind or invalid input fails at once. Counts: processed, skipped, and total when known. | Later jobs (bulk edit 8.6, import 17.2, project moves) report progress and which items were skipped; the result schema per kind covers that without a second table now. |
| D16 | Who may start, see or cancel a job? | **Nothing in Phase 1.** Jobs record `requested_by_user_id` (foreign key in Phase 2). Each later phase checks permission when queuing a job, and each step rechecks the requester's access to the items it touches. | No read path or screen is added now, so the permission matrix doesn't start yet. Rechecking per batch means losing access mid-job stops further changes. |
| D17 | What is seeded? | **`npm run db:seed` creates the one organization, "My organization", with an audit row.** Running it again, or twice at once, changes nothing. Runs as the runtime role. | Phase 2's first-admin command needs it. No demonstration data. |
| D18 | Retention? | **Functions that delete delivered outbox rows and finished jobs after 30 days, and expired idempotency keys.** Failed outbox rows and failed jobs are kept. Scheduled with the worker in Phase 2. | None of these tables is a permanent record; audit is. |
| D19 | New packages? | **None.** | Drizzle, postgres.js, Zod and Node cover everything. |
| D20 | Lint rules? | **`process.env` only in `src/config/`; no Drizzle or `@/db` imports in React components.** The health check gets its own short-lived connection, as in the Knowledge Hub, so the start page and health route no longer import `@/db`. | Turns two `CLAUDE.md` rules into checks. |

## Tables

All have a UUID primary key. Instants are `TIMESTAMPTZ`; states are text with check constraints.

| Table | Columns besides `id` |
|---|---|
| `organizations` | `singleton` (always true, unique), `name`, `version`, `created_at`, `updated_at` |
| `audit_events` | `organization_id`, `event`, `actor_type` (`system`, `user`), `actor_user_id`, `target_type`, `target_id`, `details`, `request_id`, `occurred_at` |
| `outbox_events` | `organization_id`, `event`, `payload`, `status` (`pending`, `processing`, `delivered`, `failed`), `attempts`, `available_at`, `lease_token`, `lease_expires_at`, `last_error_code`, `created_at`, `delivered_at` |
| `idempotency_keys` | `organization_id`, `actor_user_id`, `operation`, `key`, `request_hash`, `result`, `created_at`, `expires_at` |
| `background_jobs` | `organization_id`, `kind`, `status`, `requested_by_user_id`, `input`, `cursor`, `result`, `processed_count`, `skipped_count`, `total_count`, `attempts`, `available_at`, `lease_token`, `lease_expires_at`, `cancel_requested_at`, `last_error_code`, `created_at`, `started_at`, `finished_at` |

- Checks: an audit actor ID is present exactly when the type is `user`; an outbox or job lease is present exactly when it is `processing` or `running`; `delivered_at` exactly when `delivered`; `finished_at` exactly when a job is `succeeded`, `failed` or `cancelled`; counts are never negative.
- Indexes: audit by organization and time, and by target; outbox and jobs by status and due time; idempotency by expiry, plus the unique key in D11.
- Outbox payloads and job inputs hold IDs only, validated per event or kind. Never tokens, descriptions or comments.

## What is ported from the Knowledge Hub

| Copied and renamed | Changed | Left out |
|---|---|---|
| `with-transaction`, `update-versioned`, `app-error`, `error-response`, `logger`, `request-hash`, `run-idempotent`, `write-outbox-event`, `dispatch-outbox`, `retry-policy`, `db/roles` and `cli/db-roles`, `db/seed`, the four table definitions and the append-only trigger, their unit and integration tests, and the owner-connection test helper | Names to `auralith_projects`; the outbox dispatcher as of its Phase 18; roles from its Phase 17 brought forward; no collaboration process; organization without `require_two_step`, `trash_days` and the other later columns | The worker loop and its handlers (Phase 2), rate limits, email, files, backups, the audit viewer's indexes (Phase 20), its internal-rename migration |

Background jobs (D14, D15) are new code.

## In scope

1. The five tables and their migrations, including the append-only trigger (custom SQL).
2. Transactions and optimistic concurrency.
3. Errors, request IDs and the JSON logger.
4. Audit writer, outbox writer and dispatcher, idempotency, job queueing, the job runner, and the cleanup functions.
5. Database roles, `db:roles`, and `db:migrate` running it.
6. `db:seed`.
7. Test tooling that recreates the test database as the owner, migrates and applies roles, for integration and browser tests; tests connect as the runtime role.
8. The two lint rules (D20).
9. CI: two roles, `db:generate` produces no change, migrate and seed run on the application database.
10. Update `README.md` 8 (C2) and 11 (new variables), `.env.example`, Compose, and the roadmap note (C1).

## Out of scope

Users, sign-in, permissions, organization settings, SBUs, the audit viewer, email, outbox handlers, a running worker or job runner, `LISTEN/NOTIFY` and live events (Phase 5), rank keys and key allocation (Phase 5), rate limits, a production migration runner (Phase 22) and any screen. No protected read path is added, so the permission matrix doesn't start yet.

## Tests

**Unit**
- Error mapping, including that an unknown error reveals nothing.
- Logger output for a Drizzle error holding a secret in its message, SQL, parameters, detail and cause.
- Audit and outbox schemas refuse unknown events and fields; job kinds refuse invalid input, cursor and result.
- Request hash is the same for the same input in a different key order.
- Retry delays for the outbox and jobs.
- SCRAM verifier format; role setup refuses the same role for both URLs.

**Integration (PostgreSQL, as the runtime role)**
- Migrations apply to an empty database, and applying them again changes nothing.
- Constraints: a second organization, invalid states, mismatched actor, lease and finish columns.
- Audit rows refuse update, delete and truncate; the runtime role can't update, delete or truncate them, drop the trigger, or create a table.
- A failure rolls back the change, audit row, outbox row, idempotency claim and job queueing together.
- A deadlock is retried; other errors are not; nested transactions are refused.
- Optimistic concurrency: one of two simultaneous updates gets a conflict.
- Outbox: two dispatchers never hold the same live lease; an expired lease is taken over and the old holder can't record a result; retries, final failure, delivery only after commit, claims limited to chosen events.
- Idempotency: simultaneous repeats run once; different input conflicts; different actors don't share keys; an expired key can be reused.
- Jobs: a job of 1,000 test rows runs in batches, one transaction each; a crash mid-batch (lease expired, step aborted) resumes from the saved cursor with no row done twice or missed; two runners never run one job at once; a stale runner can't save a cursor; a failing batch rolls back alone, retries, then fails the job with earlier batches kept; cancelling stops between batches; a long job yields so a second job progresses; cleanup removes only old finished jobs.
- Seeding twice, and twice at once, leaves one organization and one audit row.

**Browser**
- The existing start page tests pass against the migrated test database as the runtime role. No new workflow.

## Validation checklist

- [ ] `npm ci`, lint, typecheck; each lint rule catches a deliberate violation
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] Build and `npm audit --omit=dev`
- [ ] `db:migrate` and `db:seed`, each twice, on the development database
- [ ] `db:generate` reports no changes
- [ ] Each migration's SQL reviewed
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over from Phase 0

| Item | Needed for Phase 1? |
|---|---|
| Phase 0 report says "awaiting owner review", though it is committed and pushed | Yes, please confirm it is accepted |
| Did CI pass on the push, and is the repository private? | No, but I can't check without the GitHub CLI |
| 4 moderate `npm audit` findings in the `esbuild` bundled with `drizzle-kit`, development only | Please decide whether to record them as accepted risk DEV-001. Recommendation: accept, as the Knowledge Hub did, with review when `drizzle-kit` updates |

## Required Phase Completion Report

`docs/Phase-1-Completion-Report.md`, with the same sections as Phase 0.
