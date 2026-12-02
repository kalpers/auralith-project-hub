# Phase 2: Organization, Accounts and Sign-in Implementation Plan

**Status: approved by the owner as recommended, 2026-12-02 (C1 to C6, including ADMIN-001, and D1 to D22).**

## Purpose

People can be invited, sign in with an optional second step and manage their own account, and organization admins can manage users and organization settings (16.1, which adopts the Knowledge Hub's 13.1 to 13.6). Email goes out through the outbox, which starts running in the web process. There are no projects or work items yet.

This phase is a port of the Knowledge Hub's Phase 2, as its code stands today, without what its later phases added for features this product doesn't have yet (profiles, photos, appearance, SBUs, spaces, rate limits).

## Starting state, checked 2026-12-02

- `main` at `698ded3`, level with GitHub. CI passed, as reported by the owner. Uncommitted: the Phase 1 report's status line, now "accepted".
- Tables: `organizations`, `audit_events`, `outbox_events`, `idempotency_keys`, `background_jobs`. Nothing runs the outbox dispatcher or the job runner.
- No users, sign-in, permissions module or product screens. The start page shows the product name and database health.
- `docs/accepted-risks.md` holds DEV-001 only.
- The Knowledge Hub's account packages are unchanged on npm, apart from patch releases of `nodemailer` (10.6.3) and `smtp-server` (3.21.9). Auth.js 4.24.15 still asks for `nodemailer` 7.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 16.1 adopts the Knowledge Hub's 13.3, where SBU admins invite into their own SBU, but SBUs arrive in Phase 4. | **Organization admin invitations now; Phase 4 adds SBU admin invitations.** Note it in the roadmap. | Avoids placeholder SBU tables. |
| C2 | Every protected request must go through the `permissions` module, which the roadmap builds in Phase 4. | **Create the module now with organization permissions only.** Phase 4 adds SBUs, groups and projects. The permission matrix test starts here. | Otherwise Phase 2 would check role names, which `CLAUDE.md` forbids. |
| C3 | `CLAUDE.md` says new screens use Phase 3's shared components and theme tokens, but Phase 2's sign-in and admin screens come first. | **Plain, accessible screens with layout only: no colors, icons or styling of their own. Phase 3 moves them onto its shared components**, and its plan lists them. | About ten small forms. The account rules and tests carry over unchanged; only their look is redone. Building the shell first would need a signed-in user to show. |
| C4 | Organization admins get no automatic access to others' work (`README.md` 6), but an admin reset link (13.4) lets an admin set someone's password and sign in as them. The Knowledge Hub accepted this as ADMIN-001; it doesn't carry over. | **Accept it here as ADMIN-001, with the same controls:** the user is emailed when an admin makes a reset link, changes their email address or removes their two-step, and sees a notice at next sign-in; a reset never removes two-step; every step is audited. | 13.4 is approved, and admin links are the only way to reset without SMTP. The controls make impersonation visible; they can't prevent it for an account without two-step. Until the audit viewer (Phase 20), only the database shows the audit rows. |
| C5 | `README.md` requires Auth.js. Its Credentials sign-in supports only signed-token sessions, which can't be ended early, but deactivation must take effect at once (12.8). | **Auth.js 4.24.15, with a random session ID in the token, checked against a `user_sessions` table on every request.** | Same as the Knowledge Hub (its C4). Keeps the contract and gives immediate sign-out. |
| C6 | Auth.js 4 expects `nodemailer` 7, which has high-severity advisories. | **`nodemailer` 10.6.3 with an npm override scoped to `next-auth`.** | Auth.js loads nodemailer only for its Email provider, which isn't used. `npm audit --omit=dev` stays clean. Same as the Knowledge Hub (its C5). |

## Decisions for the owner

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Password storage? | **Argon2id from Node's built-in crypto** (19 MiB, 2 passes), settings stored with each hash, at most 4 hashes at once. | No package needed; proven in the Knowledge Hub on this Node version. Stored settings allow later strengthening. |
| D2 | Password rules? | **12 to 128 characters.** Refuse common passwords, the user's email address and name, and the product name. No forced character mix or expiry. | 13.4. |
| D3 | Common-password list? | **Copy the Knowledge Hub's list** (46,045 entries of 12 or more characters from SecLists, MIT), with its license file. | Already reviewed there; works offline. |
| D4 | Lockout? | **5 failures lock an account for 15 minutes, doubling to at most 24 hours** until a successful sign-in or reset. Wrong two-step codes count. Admins can unlock. Unknown addresses take the same time. Attempts during a lock aren't audited; the lock is. | 13.4. Temporary locks limit how long someone can block another person. Auditing every attempt would let anyone fill the append-only log. |
| D5 | What do sign-in failures say? | **One message for a wrong password, unknown address, locked or deactivated account**, with equal hashing work. Reset requests always get the same answer, and send at most one email per account every 5 minutes. | Reveals nothing about who has an account. |
| D6 | Session length? | **7 days without use, 30 days at most.** Ended by sign-out, password change (other sessions), reset, deactivation and two-step removal. Users can sign out everywhere. Ended sessions are deleted after 30 days. | Suits daily use. |
| D7 | Links? | **Random 256-bit tokens, stored only as SHA-256, single use.** Invitations last 7 days, emailed resets 1 hour, admin links 24 hours. A new link cancels the previous one of its kind. The token is in the URL fragment and posted by the page. | A database leak reveals no usable link. Fragments stay out of server logs and referrer headers. |
| D8 | Emailed links? | **The outbox holds the user ID and purpose; the handler makes the link at delivery.** A retry replaces it. | Phase 1 D9: no tokens in the outbox. |
| D9 | Admin-made links? | **Shown once on screen**, never logged or stored readable. | 13.2, 13.4. |
| D10 | First administrator? | **`npm run admin:create -- --email --name` prints a one-time setup link**, refused if an active admin exists. `npm run admin:recover` makes a reset link for an existing admin and can remove their two-step. Both audited. | 13.1. No password on a command line; recovery needs server access. |
| D11 | Two-step? | **6-digit time-based codes and 10 single-use recovery codes stored hashed.** A code can't be reused. Secrets are encrypted with AES-256-GCM and bound to their user. | 13.5. An unencrypted secret in a backup would defeat it. |
| D12 | Required two-step? | **Users without it can only set it up or sign out.** Turning the requirement on applies to existing sessions at once; the admin must have it first. | 13.5. Prevents an admin locking themselves out. |
| D13 | Secrets? | **`APP_SECRET`, at least 32 random bytes, required.** Separate keys are derived for sessions and two-step. | One value to configure and back up. Losing it signs everyone out and needs two-step set up again. |
| D14 | SMTP? | **Environment variables, not a screen.** Absent means email is off and admins use links. TLS required unless the host is loopback. Settings show only on or off, with a test-email button. Queued email waits while email is off. | Keeps SMTP credentials out of the database. |
| D15 | Background work in the web process? | **Start it through `src/instrumentation.ts`, with the runtime check in `src/config/startup.ts`:** the outbox every 5 seconds (account email on its own claim, so a slow mail server holds up nothing else), the job runner every 5 seconds claiming only kinds this version knows, and hourly cleanup (delivered outbox rows, finished jobs, expired idempotency keys, old sessions). Each loop catches and logs its own errors and never overlaps itself. | Phase 1 D10 and D18. Claiming only known kinds means an older process during an upgrade never fails a newer kind's job. There are no job kinds yet, so the runner claims nothing until a later phase adds one. |
| D16 | Organization permissions? | **`organization.manage-settings`, `users.view`, `users.invite`, `users.manage`, `organization.manage-admins`**, held through an `admin` assignment. The last active admin can't be removed or deactivated, even by two admins at once. | One mapping in the permissions module; code checks permissions only. |
| D17 | Can ordinary users see the user list? | **No. Admins only, with email addresses.** | Nothing needs it until projects, assignees and mentions (Phase 4 and later). |
| D18 | Deactivate and anonymize? | **Deactivation ends sessions and links at once, removes the admin role, and can be reversed. Anonymizing is for deactivated users only, can't be undone, replaces the name with "Former user" and removes the email address, password and two-step data.** | 16.1. The row and ID stay, so work and audit keep their references. |
| D19 | Email addresses? | **Trimmed, lowercased, unique. Admins change them and the user is told; users can't.** | Address changes are an account-takeover route. Users change their own name. |
| D20 | Cookie and names? | **Session cookie `auralith_projects.session`** (`__Host-` prefixed over HTTPS), `HttpOnly`, `SameSite=Lax`. | Phase 0 D1 fixed the internal name for cookies. |
| D21 | Sign-in limits per network address? | **Not now; Phase 20 adds rate limits**, as the roadmap says. Until then the per-account lockout (D4) is the only limit. | Building them now would bring a later phase forward. The Knowledge Hub ran the same way until its Phase 17. |
| D22 | Packages? | **`next-auth` 4.24.15 (ISC), `nodemailer` 10.6.3 (MIT-0), `otpauth` 9.6.0 and `uqr` 0.1.3 (MIT). Development: `smtp-server` 3.21.9 (MIT-0), `@types/nodemailer` 8.0.2 (MIT).** | Licenses read from npm today. The Knowledge Hub uses the same packages, at slightly older patch releases for two. `uqr` draws the setup code on the server, so the secret reaches no outside service. |

## What is ported from the Knowledge Hub

| Copied and renamed | Changed | Left out |
|---|---|---|
| `modules/auth` (accounts, links, sessions, sign-in, two-step, passwords, secrets, lockout, account emails and events, common-password list), `modules/organization` users and settings, `modules/permissions/authorize` and organization permissions, `http` (current actor, action state, run action, request origin), `infrastructure/email/mailer`, the outbox worker loop, `cli/create-admin`, `recover-admin` and `command`, their tests and the account test helpers | Names, cookie and text for this product; settings hold only the organization name and required two-step; the worker also runs the job runner and job cleanup; the account screens are plain (C3) | Profiles, photos, titles and appearance (Phases 3 and 17); SBUs, spaces, groups and their permissions (Phase 4); rate limits and security headers beyond `Referrer-Policy` (Phase 20); embed sites, file limits, search language, trash days; the collaboration process's sign-in |

## Tables

| Table | Purpose |
|---|---|
| `users` | Email, name, status (`invited`, `active`, `deactivated`, `anonymized`), password hash, failures and lock time, version, timestamps |
| `organization_role_assignments` | User and role (`admin`) |
| `user_sessions` | User, hashed session ID, last use and expiry times |
| `account_links` | User, purpose (`invitation`, `reset`), hashed token, creator, expiry, use and cancel times |
| `two_step_credentials` | Encrypted secret, confirmed time, last accepted time step |
| `two_step_recovery_codes` | Hashed code, used time |
| `account_notices` | Security notices shown at the next sign-in (C4) |

`organizations` gains `require_two_step`. `audit_events.actor_user_id`, `idempotency_keys.actor_user_id` and `background_jobs.requested_by_user_id` gain foreign keys to `users`.

## Screens

Sign in, two-step, accept invitation, request and complete a reset, my account (name, password, two-step, sessions), users (list, invite, user details), and organization settings. Plain and accessible (C3). The start page becomes a signed-in page with no content; the health endpoint stays.

## Security rules

- Authorization runs on the server in every page, action and route, through the `permissions` module. A redirect is never the check.
- Server actions and routes check the request origin. Links use `APP_BASE_URL`, never the request's host. Return addresses after sign-in must be local paths.
- Account and link pages are not cached and send `Referrer-Policy: no-referrer`.
- Passwords, tokens, codes and secrets are never logged, audited or put in the outbox.
- Audited: sign-in, failure (known accounts only), lock, unlock, sign-out, invitation, acceptance, link creation, reset, password, email, name, two-step, role, deactivation, reactivation, anonymizing and settings changes.

## In scope

1. The seven tables, the new column and the foreign keys, in one generated migration.
2. Accounts, sign-in, sessions, links, two-step, lockout and account email, as above.
3. The `permissions` module with organization permissions (C2).
4. Background work started in the web process (D15).
5. `admin:create` and `admin:recover`.
6. The screens above.
7. `APP_SECRET` and SMTP settings in `src/config/`, `.env.example` and CI.
8. ADMIN-001 in `docs/accepted-risks.md`, if approved (C4); `README.md` and roadmap notes for C1 and C3.

## Out of scope

SBUs, groups, projects, SBU invitations, project permissions, notification preferences, profiles and photos, light and dark modes (Phase 3), rate limits and the audit viewer (Phase 20), SSO.

## Tests

- **Unit:** password rules, lockout delays, time-based codes against the RFC 6238 test values, encryption tampering, link expiry, safe return paths, request origin, permission mapping, configuration.
- **Integration:** each command's success, refusal, audit and rollback; the first permission matrix over every Phase 2 query and command, for anonymous, invited, active, admin, deactivated and two-step-pending actors, failing if a new one has no entry; links and codes used twice at once work once; sessions ending; lockout under simultaneous attempts; two admins removing each other at once leaves one; email through a local SMTP server, with retry and no token in the outbox, audit or logs; the admin commands; the worker loops start once and survive a failing run.
- **Browser:** first admin setup, invite and accept, sign in and out, reset, two-step set up and use, required two-step, deactivation ending a live session, a non-admin refused admin pages, and a test that fails when a page is added without stating its access.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 1 data
- [ ] Every page, route, action, query and command is in the permission matrix
- [ ] Captured logs, audit and outbox rows hold no password, token, code or secret
- [ ] The worker delivers an email from the production build to a local test server
- [ ] No secret in the repository; `.env.example` updated
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 2? |
|---|---|
| The owner role is a PostgreSQL superuser | No, Phase 20 or the installation guide (Phase 22) |
| Uncaught errors bypass the logger | Only for the worker, which catches its own (D15) |
| Is the GitHub repository private? | No, but please confirm when convenient |

## Required Phase Completion Report

`docs/Phase-2-Completion-Report.md`, with the same sections as before.
