# Phase 20: Hardening Implementation Plan

**Status: approved by the owner, 2026-12-09, as recommended (C1 to C5, D1 to D30).**

## Purpose

Build the approved features the Roadmap lists for this phase, a port of the Knowledge Hub's Phase 17:

- 16.2 organization admins edit the global lists: item types, priorities, resolutions, link types and custom fields;
- 16.3 the audit viewer: organization admins see all events, SBU admins their own SBU's, never descriptions or comments, restricted item titles hidden;
- 17.3 documented, tested backup scripts for the database and files together;
- the Roadmap's other hardening items: retention, rate limits, security headers.

16.4 (automation rules), 17.4 (Jira import, Phase 23) and the Phase 21 load and end-to-end validation are not built here.

## Starting state (checked 2026-12-09, recheck before coding)

- `main` at `03ce442`, tree clean. Phase 19 accepted.
- **16.2.** `/admin/item-types` and `/admin/fields` exist (Phases 5 and 10). Priorities, resolutions and link types are seeded per organization and have no editor (tables `priorities`, `resolutions`, `link_types`; comments say "edited from Phase 20").
- **16.3.** `audit_events` is append-only (triggers, runtime role can only SELECT and INSERT) and has `sbu_id` and indexes by organization/time, SBU/time and target. Events carry IDs and small validated details only. **No viewer, no `audit.view` permission, no label table.** ADMIN-001 names the audit viewer as a review trigger.
- **Retention.** Cleanups run hourly in `src/infrastructure/background/worker.ts`: delivered outbox, finished jobs, idempotency keys, sessions, notices (90 days), leftover uploads, trash (fixed 30 days, `TRASH_DAYS` in `lifecycle-rules.ts`), imports. No settings screen lists them. Audit rows are never deleted.
- **Rate limits.** None, except Phase 19's database-counted export guard (10 a minute, `rate_limited` error). Phase 2 D21 deferred address limits to this phase. Account lockout exists.
- **Headers.** Only `Referrer-Policy: no-referrer` in `next.config.ts`. No CSP, no `src/proxy.ts`.
- **Database roles.** Owner and runtime roles exist since Phase 1 (`src/db/roles.ts`, `npm run db:migrate` applies them). Phase 2 left "owner role is a superuser" to this phase or the installation guide.
- **Backups.** None. Files live in `stored_objects` (disk or S3 adapters). No `src/cli/backup.ts`.
- Scripts in `package.json` have no `backup*`.

## Port from the Knowledge Hub

Read in `../auralith-knowledge-hub`: its Phase 17 plan and report, `docs/Backups.md`, `src/infrastructure/backup/backup.ts`, `src/cli/backup.ts`, `src/infrastructure/rate-limit/*`, `src/http/rate-limits.ts`, `src/http/security-headers.ts`, `src/proxy.ts`, `src/modules/auditing/{audit-log,audit-rules,audit-labels}.ts`, `src/app/admin/audit/page.tsx`, `src/app/api/audit/export/route.ts` and their tests.

| Part | Copied (renamed, retested here) | Changed | Left out |
|---|---|---|---|
| Rate limiter | Fixed in-memory windows, `RateLimitedError`, client address with `TRUSTED_PROXY_HOPS`, `limitRequest`, tests | Limit table is for this product's actions (D13); replaces Phase 19's database-counted export guard | Pages, collaboration and share limits |
| Security headers | CSP builder, static headers, HSTS on https only, nonce in `proxy.ts` | CSP is tuned to this app: no Mermaid, no embeds, no collaboration server; `connect-src` includes the live-events stream (D17) | `frame-src https:`, `ws:` origin |
| Backup and restore | `backup`, `backup:verify`, `backup:restore`, manifest, checksums, snapshot-then-files order, refuse non-empty targets, `Backups.md` | File list comes from this schema's `stored_objects` and profile photos; table counts and migration number from this database; no collaboration state | Page-specific content checks |
| Audit viewer | Event label table with test, keyset paging, filters, CSV export, hidden-title rule | Visibility rules are this product's (restricted items, SBU scope, project access); labels for this product's events; export capped at 5,000 rows like Phase 19 | Spaces and page events |
| Retention | "Data kept" section | Trash period stays fixed (D21) | Configurable trash days |

Nothing is imported from the Knowledge Hub at run time.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | The Roadmap says "retention", but audit rows are append-only (16.3, `README.md` 7.2, Phase 1 C3 required this plan to ask before adding a deletion path). | **No deletion of audit rows, ever, in this phase.** Retention here means: list every other period on the settings screen, and keep audit forever. Backups document that removed data stays in older backups. | No approved exception covers audit deletion. The Knowledge Hub made the same choice. |
| C2 | 16.3 says titles of restricted items are hidden, and organization admins have no automatic project access. An organization admin can see all audit events, and an event's target is often an item. | **The viewer never shows an item's key, title or summary unless the viewer can view that item (same access filter as every read path). Otherwise the row shows "a restricted or unavailable item" and the target link is absent. A hidden and a missing item look the same. Details hold IDs only, and names are looked up at display time with the viewer's access.** | `CLAUDE.md`: hidden and missing give the same response, and ITEMS-001. The viewer and its export join the permission matrix. |
| C3 | ADMIN-001 review trigger: "the audit viewer". The viewer makes admin impersonation visible, which is a control, not a new risk. | **Keep ADMIN-001 accepted. Add scope: admins can read audit events. Add a control: every organization admin can see reset links, two-step removals, email changes and "admin granted themselves access" events made by any other admin, and the viewer cannot be used to edit or delete.** Update the "Until the audit viewer (Phase 20)" sentence in Controls. | Same as the Knowledge Hub. Needs your approval to record. |
| C4 | The audit viewer is a new place item keys appear (ITEMS-001 trigger "any new place an item key or number is shown"). | **Keep ITEMS-001 unchanged under C2's rule, and record the review.** | Same rule as every earlier read path. |
| C5 | CLAUDE.md allows "free packages only"; backups need `pg_dump` and `pg_restore` from the PostgreSQL 17 client tools. | **Use them from `PATH` or `POSTGRES_BIN_DIR`. They are not npm packages and carry the PostgreSQL license. CI installs them.** | The reliable way to dump PostgreSQL. Same as the Knowledge Hub. |

## Decisions for the owner

### Global lists (16.2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Which lists get editors now? | **Priorities, resolutions and link types, on new screens under `/admin`. Item types and custom fields keep their screens from Phases 5 and 10. All four sit in one "Global lists" group in the admin sidebar.** | 16.2 names these five. |
| D2 | Permission? | **New organization permission `lists.manage` (admin role) for priorities, resolutions and link types. Item types keep `item-types.manage` and fields `fields.manage`.** | Check permissions, not roles. A separate permission lets a later role hold only this. |
| D3 | Priorities: what can change? | **Add, rename, reorder (rank), choose the default, and archive. Names unique ignoring case. Archived ones stay on items that have them, are not offered when choosing, and can be restored. Never deleted.** | Items refer to them, and history shows old names. Matches how item types behave. |
| D4 | Resolutions: what can change? | **Add, rename, reorder, choose the default, archive and restore. The default can't be archived. Resolutions on items and in workflow rules are unaffected by renaming. Never deleted.** | Workflows and reports reference them by ID. |
| D5 | Link types: what can change? | **Add a type with its two phrases (for example "blocks" / "is blocked by", or one phrase if symmetric), rename phrases, archive and restore. The four built-in types (Blocks, Relates, Duplicates, Clones) can have phrases renamed but never archived, so Phase 18 clone links keep working.** | The `built_in` column in `link_types` exists for exactly this. |
| D6 | Effects on existing data and reads? | **Edits take effect at the next request. Renaming is not rewritten into history (history holds IDs; text is read at display time). Archived values still show on items and in filters and reports, with "(archived)". Every command uses the existing optimistic version check, runs in one transaction, and is audited with IDs only.** | No migration of item data. Filter language and reports keep working for old items. |
| D7 | Limits? | **At most 50 priorities, 50 resolutions and 100 link types per organization; names 1 to 60 characters, control characters refused.** | Bounds menus and the filter language's value lists. |

### Audit viewer (16.3)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D8 | Who sees what? | **New organization permission `audit.view` (admin role): every event in the organization. New SBU permission `sbu.view-audit` (SBU admin role): events whose `sbu_id` is one of the SBUs they administer. Nobody else. Events with no SBU are visible to organization admins only.** | 16.3. Permissions, not roles. |
| D9 | Screens? | **`/admin/audit` and `/sbus/[sbuId]/audit`, one shared component. Columns: time, event in plain words, who, what it was about (subject to C2), SBU, and details in plain words. Keyset paging, 50 rows a page.** | Same as the Knowledge Hub. |
| D10 | Filters? | **Date range (UTC), group of event (sign-in and accounts, SBUs and groups, projects, items, workflow and lists, files, notifications, reports, import and export, system), the person who did it, the target by ID from a link, and the SBU (organization admins only). All parameterized.** | Needed to find things in a large log. |
| D11 | Export? | **A CSV of the current filter, up to 5,000 rows, same labels and hiding as the screen, written with Phase 19's CSV writer (formula-safe cells). Over 5,000 is refused with a message to narrow the filter. Audited as `auditing.exported` with the row count and which filters were set, never their values. Limited by D13.** | Admins hand audit trails to others. Same cap as item export. |
| D12 | Labels and indexes? | **One plain-words label table covering every event in `auditEventDefinitions`, with a unit test that fails for an event with no label. Add indexes `(organization_id, actor_user_id, occurred_at)` and `(organization_id, event, occurred_at)`. Measure the filters on 1,000,000 generated rows, goal 300 ms each, and report the real numbers.** | A new event can't reach the screen unlabeled. The filters need the indexes. |

### Rate limits

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | Limits? | **In memory, fixed windows, per process. By address: sign-in 30 in 15 minutes, invitation and reset links 10 in 15 minutes, all other requests 600 a minute. By person: any request 300 a minute, comment 30 a minute, upload 60 an hour, import start 20 an hour, export (item or audit) 30 an hour with the 10-a-minute item guard replaced by this, search 60 a minute, live-stream connect 30 a minute, bulk edit start 20 an hour.** | One web process (`README.md` 3), no Redis. Generous for normal use, tight where a flood costs email or CPU. |
| D14 | Response? | **HTTP 429, structured `rate_limited` error with `Retry-After`. Forms say "Too many attempts. Try again in N minutes." Logged with the limit's name, user ID and address (never content). Not audited.** | `README.md` 9. A flood must not fill the audit log. |
| D15 | Client address? | **The socket address, unless `TRUSTED_PROXY_HOPS` (default 0, read in `src/config/`) says how many proxies to trust in `X-Forwarded-For`.** | A spoofed header must not dodge or aim a limit. Phase 22 sets it for production. |
| D16 | Tests? | **`RATE_LIMITS=off` for Playwright, refused unless `APP_BASE_URL` is on loopback. Unit tests with a test clock. Integration tests that each limit refuses after its count and allows after the window. The permission matrix checks that a limit never replaces a permission check and never reveals what exists.** | Browser tests fire many requests. |

### Security headers

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D17 | CSP? | **Set in a new `src/proxy.ts` with a fresh nonce per request: `default-src 'self'`, scripts `'self'` plus nonce and `'strict-dynamic'` (no `unsafe-eval` in production), `style-src 'self' 'unsafe-inline'` (React style attributes), `img-src 'self' data: blob:`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`. No embeds and no `frame-src`.** | Content has no raw HTML or scripts already, so this is a second layer. |
| D18 | Other headers? | **`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (kept), a `Permissions-Policy` turning off camera, microphone, geolocation, payment and USB, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, and `Strict-Transport-Security` only over https.** | Standard set. File and photo routes keep their own stricter headers. |
| D19 | Violation reports? | **None. Browser tests fail on any CSP violation in the console.** | A report address is a new unauthenticated route. |

### Retention

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D20 | Audit rows? | **Kept always (C1).** | Append-only. |
| D21 | Trash period? | **Stays 30 days, fixed (Phase 18 excluded a configurable trash period).** | No approved feature asks for a setting. |
| D22 | Showing the periods? | **A read-only "Data kept" section on `/admin/settings` listing: audit (always), trash 30 days, notices 90 days, sessions (existing max), delivered email and notices 30 days, finished jobs 30 days, idempotency keys, unfinished import uploads 1 day, finished imports 1 week. Text says backups keep data after it is removed.** | Admins must be able to answer "how long do you keep this". Values come from the constants the cleanups use, so the screen can't drift. |

### Database roles

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D23 | Superuser owner? | **No code change. Confirm in the report that the runtime role is not a superuser, has no CREATE, can't truncate, and can't change or remove audit and history rows (an integration test exists; extend it for new tables). Document that the owner role should not be a superuser in production and what it needs (CREATE on the database, ownership of the schema, `pg_dump` access).** | Roles exist since Phase 1. The installation guide is Phase 22. |

### Backups (17.3)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D24 | What is in a backup? | **A folder: `database.dump` (`pg_dump` custom format), `files/` with every stored object the dump refers to (attachments, images, profile photos, temporary import uploads excluded), and `manifest.json` (time, migration number, app version, SHA-256 per item, row count per table). Never `APP_SECRET` or `.env`.** | Database and files together, one set. |
| D25 | Commands? | **`npm run backup -- --to <folder>`, `npm run backup:verify -- --from <folder>` (checksums and `pg_restore --list`) and `npm run backup:restore -- --from <folder>`, which refuses a database with tables or a file store already holding the files, then `db:migrate`.** | A restore can never overwrite a live installation. |
| D26 | Consistency? | **The dump is taken first, in one snapshot, then the files it refers to are copied. Removed stored objects stay in storage 24 hours before deletion (check the existing delay in `file-events`; add one if it is shorter). The web process may keep running.** | No downtime, and no file the dump refers to vanishes. |
| D27 | Connects as whom? | **The owner role from `MIGRATION_DATABASE_URL`; files through the configured storage (disk or S3).** | `pg_dump` needs to read every table. |
| D28 | Encryption and schedule? | **Not built in. `docs/Backups.md` explains daily scheduling (Task Scheduler, cron, systemd), off-machine copies, encryption at rest, a quarterly restore test, and that a backup holds everything including password hashes.** | A backup tool that invents encryption invites mistakes. |
| D29 | Tests? | **An integration test fills a database with every kind of content, backs up, restores into a second database and file store, and compares every table's row count, every stored object's bytes, and that a restored item opens. Also: a corrupted file fails verify, and a non-empty target refuses restore. Real `pg_dump` and `pg_restore` 17.** | The restore is the only proof of a backup. |

### Tables and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D30 | Schema and packages? | **One generated migration: the two audit indexes, `lists.manage`-related columns only if needed (`archived_at` on `priorities`, `resolutions` and `link_types` if not already present). No new tables. No new packages.** | Everything else uses Node, Next.js, Drizzle and PostgreSQL tools. |

## Permission matrix and tests

- New read paths: the audit list and export (C2, D8) join the permission matrix, including: restricted item never named to an admin who can't view it; hidden and missing targets identical; an SBU admin never sees another SBU's events; an organization admin with no project access sees the event but not the item.
- New commands for priorities, resolutions and link types check `lists.manage` on the server.
- **Unit:** label coverage, audit filter rules, list rules (limits, default, built-in link types), rate-limit windows, address parsing, CSP builder, backup manifest and checksums.
- **Integration (real PostgreSQL):** the above permissions, keyset paging, export cap, list edits with archived values still readable, each rate limit, runtime role cannot touch audit rows, backup and restore round trip.
- **Playwright:** edit and reorder priorities, resolutions and link types; admin finds an event in the viewer and exports it; SBU admin sees only their SBU; a rate-limited form shows its message; no CSP violation on the main screens.
- **Measured:** D12 on 1,000,000 generated rows.

## Validation checklist

- [ ] `npm run lint`, `npm run typecheck`
- [ ] Unit, integration and Playwright tests (run in PowerShell)
- [ ] `npm run build`
- [ ] `npm audit --omit=dev`
- [ ] Backup, verify and restore run by hand against the dev database
- [ ] Measured audit timings
- [ ] `docs/accepted-risks.md` updated only for what you approve (C3, C4)
- [ ] `docs/Backups.md` written

## Not built here

Automation rules (16.4); background or larger exports; configurable trash or audit retention; audit deletion or archiving; Jira import (Phase 23); SSO; a public API; backup encryption or scheduling; a database-backed or shared rate limit (needed only if a second web process is ever run); per-person quotas; end-to-end and load validation (Phase 21); production Compose and the AWS guide (Phase 22).

## Completion report

`docs/Phase-20-Completion-Report.md`, with real command results, the audit timings, how to move an existing install to the new headers and `TRUSTED_PROXY_HOPS`, and any deviations. Then stop for owner review.
