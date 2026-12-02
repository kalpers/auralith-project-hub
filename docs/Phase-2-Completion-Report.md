# Phase 2 Completion Report

**Status: accepted by the owner, 2026-12-02. Committed and pushed (`afc2af6`); CI passed.**

## Summary

People can be invited, sign in with an optional second step and manage their own account. Organization admins can manage users and organization settings. Email goes out through the outbox, which now runs in the web process along with the job runner and hourly cleanup. C1 to C6 and D1 to D22 were built as approved, with the differences listed under Architectural decisions. The screens are plain and unstyled, as C3 decided; Phase 3 moves them onto its shared components.

The code is the Knowledge Hub's Phase 2 (`cfa9950`), renamed, with one fix it made later (below). It doesn't include what the Knowledge Hub added after its Phase 2 for SBUs, spaces, profiles, appearance or rate limits.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. Added `next-auth` 4.24.15, `nodemailer` 10.6.3 (with an override for `next-auth`, C6), `otpauth` 9.6.0 and `uqr` 0.1.3; for tests `smtp-server` 3.21.9 and `@types/nodemailer` 8.0.2.

The local `.env` now has a generated `APP_SECRET` and empty `SMTP_` settings (email off).

## Policies

- Every command and query checks the actor's status, session, two-step requirement and permission in its own transaction, through the `permissions` module. Pages and actions don't check role names.
- Failed sign-ins look the same whatever the reason. Attempts are counted before the password is checked, so simultaneous guesses can't exceed the limit.
- Passwords, link tokens, session IDs and recovery codes are stored only as hashes. Two-step secrets are encrypted and bound to their user.
- Emailed links are made at delivery. No token reaches the outbox, audit or logs.
- An admin reset link, email change or two-step removal tells the user (ADMIN-001).
- Every page sends `Referrer-Policy: no-referrer`, and account pages aren't cached.

## Architectural decisions

As approved in `docs/Phase-2-Implementation-Plan.md`. Details decided while building:

- **Background worker (D15).** It moved to `src/infrastructure/background/`, since it now runs more than the outbox. Three loops: account email (its own claim, limited to account events), jobs (only kinds listed in `src/infrastructure/jobs/job-kinds.ts`, which is empty, so it does nothing yet) and hourly cleanup (delivered outbox rows, finished jobs, expired idempotency keys, old sessions). Each loop never overlaps itself, logs a failure without its message, and carries on. `src/config/startup.ts` starts it from `src/instrumentation.ts`.
- **Fix taken from the Knowledge Hub's later code:** password rules also refuse the short product name ("Auralith Projects"). Its later `autoComplete="off"` change on account forms came with its restyled components, so it waits for Phase 3.
- **Behaviour carried over from the Knowledge Hub's Phase 2 report, not listed in my plan:** attempts during a lock aren't audited (the lock is); deactivation removes the admin role, so reactivating doesn't restore it; public reset requests send at most one email per account every 5 minutes; ended and expired sessions are deleted after 30 days.
- **Start page.** It now needs sign-in and shows the person's name, any security notices and links to their account and the admin pages they may use. The database health display moved out; `/api/health` stays public. The old start-page browser test became `tests/e2e/health.spec.ts`.
- **Session cookie:** `auralith_projects.session`, or `__Host-auralith_projects.session` over HTTPS (D20). Keys derived from `APP_SECRET` are labelled `auralith_projects:…`.

## Migrations

| Migration | Contents |
|---|---|
| `0002_accounts` | `users`, `organization_role_assignments`, `user_sessions`, `account_links`, `two_step_credentials`, `two_step_recovery_codes`, `account_notices`; `organizations.require_two_step`; foreign keys from `audit_events.actor_user_id`, `idempotency_keys.actor_user_id` and `background_jobs.requested_by_user_id` to `users`. Generated. |

Reviewed, and applied twice over the Phase 1 data in the development database. `db:generate` reports no changes. PostgreSQL shortens one constraint name over 63 characters (`organization_role_assignments_organization_id_organizations_id_fk`) with a harmless notice, as in the Knowledge Hub.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed (424 packages) |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed, no warnings |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's 4 moderate findings |
| `npm run test:unit` | 107 passed (11 files) |
| `npm run test:integration`, as the runtime role | 340 passed (11 files), before and after `npm ci` |
| `npm run test:e2e` against `next dev` | 10 passed |
| `npm run test:e2e` with `CI=1` against the production build | 10 passed |
| Permission matrix | 26 protected commands and queries for 8 kinds of actor (anonymous, invited, deactivated, ended session, another user's session, user, admin, admin who must set up two-step). It fails if an operation is exported without an entry. Server actions are covered through the commands they call |
| Pages | A browser test fails if a page is added without stating its access, and checks each page's redirect, `no-store` and `no-referrer` |
| Worker in the production web process | A one-off script made a throwaway `_worker_test` database, queued a reset email, and started `next start` with SMTP pointed at a local test server. The email arrived within about a second, with a reset link made at delivery. The outbox row was `delivered` and held only the user ID. The script and database were then removed |
| No token in outbox, audit or logs | Checked by the account email integration tests |
| `db:migrate` twice, `db:seed`, `db:generate` | Passed, no changes |
| `POSTGRES_PASSWORD`, the runtime password and `APP_SECRET` in any file git would add | Not found. `.env` is ignored |
| CI | Passed on `afc2af6`, as reported by the owner, 2026-12-02. CI now sets a throwaway `APP_SECRET` |

Tests ran in PowerShell. One unit run in Git Bash failed every file with no tests run, the drive-letter problem `CLAUDE.md` warns about; the same run in PowerShell passed.

## Tests executed

- **Unit:** configuration (`APP_SECRET`, SMTP settings complete or off), password rules (including both product names), password hashing, lockout delays, link lifetimes and fragments, time-based codes against the RFC 6238 values, encryption tampering, recovery codes, safe return paths, request origin, and the worker's repeat loop (runs at once, never overlaps, survives and logs a failure without its message, runs again while more is waiting, stops).
- **Integration:** every account and admin command's success, refusal, audit and rollback; the permission matrix; links and codes used twice at once work once; sessions ending; lockout under simultaneous attempts; two admins removing each other at once leaves one; email through a local SMTP server, with retry and no token in the outbox, audit or logs; the admin commands; Phase 1's tests, with idempotency now using real users and the table list updated.
- **Browser:** page list and access; first admin set up with the command; invite and accept; sign in and out; a non-admin refused admin pages; sign-in from another site refused; admin reset link with the user told; the public reset page says the same for anyone; two-step set up and used; deactivation ending a live session; required two-step; the health endpoint.

## Not tested

- HTTPS, where the cookie is `Secure` with a `__Host-` name.
- A real SMTP server with TLS and a password. Refusing a server without TLS is tested.
- `npm run admin:recover` as a command. The function behind it is tested; `admin:create` ran as a command in the browser test.
- Scanning the setup QR code with a phone. Codes were made from the key.

## Files changed

New: `src/app/` (sign-in, two-step setup, invitation, reset, account and admin pages, actions, the Auth.js route), `src/cli/` (`command`, `create-admin`, `recover-admin`), `src/components/`, `src/http/`, `src/instrumentation.ts`, `src/config/runtime.ts`, `src/config/startup.ts`, `src/infrastructure/background/`, `src/infrastructure/email/`, `src/infrastructure/jobs/job-kinds.ts`, `src/modules/auth/` (with the common-password list and its license), `src/modules/organization/` (users, settings), `src/modules/permissions/`, seven table files in `src/db/schema/`, `drizzle/migrations/0002_accounts.sql` and its snapshot, `tests/helpers/accounts.ts` and `two-step-code.ts`, `tests/integration/auth/`, `tests/integration/permissions/`, `tests/types/smtp-server.d.ts`, `tests/e2e/accounts.spec.ts`, this report.

Changed: `src/app/page.tsx`, `src/config/env.ts`, `tooling-env.ts` and the configuration test, the Phase 1 schema files (foreign keys, `require_two_step`), the audit event list, the logger test, two Phase 1 integration tests, `tests/e2e/start-page.spec.ts` (now `health.spec.ts`), `next.config.ts`, `package.json` and the lock file, `.env.example`, the CI workflow, `README.md` 11, the roadmap rows for Phases 3 and 4, `docs/accepted-risks.md` (ADMIN-001), and the Phase 2 plan's status line.
## Risks

- **ADMIN-001** recorded as approved: an organization admin can sign in as a user through a reset link, made visible by notices and audit rows.
- Someone who knows an address can lock that account for a time (D4). There are no limits per network address until Phase 20 (D21).
- A password that is right but needs a code gets a different answer from a wrong one, as two-step sign-in usually does.
- Auth.js 4 is an older release line. Our code uses it only for sign-in, sign-out and the cookie.
- `tsx`, which `admin:create` and `admin:recover` run on, is a development dependency. A production installation needs it or another way to run the commands (Phase 22).

## Remaining issues

- Phase 3 moves the plain account screens onto shared components (C3).
- Phase 4 adds SBU admin invitations (C1) and the rest of the permission engine.
- From earlier phases: the owner role is a PostgreSQL superuser; `db:migrate` uses a development dependency (Phase 22); integration tests leave `auralith_projects_seed_test`; confirm the GitHub repository is private.
- `CLAUDE.md`'s "Commands" section still says commands are "planned". It is your file, so I left it; the commands are in `README.md` 11.

## Next-phase readiness

Ready to plan Phase 3 (app shell and look and feel) after owner review. Its plan must list Phase 2's ten screens to move onto the shared components, choose the icon set, and add each person's light or dark choice.
