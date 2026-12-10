# Phase 20 Completion Report

**Status: accepted by the owner, 2026-12-10, CI passed.** The plan was approved as recommended on 2026-12-09 (C1 to C5, D1 to D30).

## Summary

Hardening for areas 16.2, 16.3 and 17.3, plus rate limits, security headers, retention and backups (ported).

- **Global lists (16.2).** `/admin/priorities`, `/admin/resolutions` and `/admin/link-types`, for people with the new `lists.manage` permission. Add, rename, reorder, archive and restore; one default priority and one default resolution (set by an `is_default` flag, not by name or rank); built-in link types can't be archived. Archived entries are not offered in any chooser and are refused for new use, while existing items keep them.
- **Audit viewer (16.3).** `/admin/audit` for organization admins (`audit.view`) and `/sbus/<id>/audit` for an SBU's admins (`sbu.view-audit`). Plain-words labels for every event, filters (date range, kind, person, target), keyset paging of 50, and a CSV export of the current filter capped at 5,000 rows. Items, projects, SBUs, groups and people are named only where the reader can browse them; a hidden item and a missing item are both "An item you can't open". Organization admins get no project access through this screen.
- **Rate limits.** In-memory fixed windows, per process: by address (sign-in 30 per 15 min, invitation and reset links 10 per 15 min, everything else 600 per minute) and by person (request 300/min, comment 30/min, upload 60/h, import 20/h, export 30/h, bulk edit 20/h, search 60/min, live connection 30/min). Answers are HTTP 429 with `Retry-After`; forms say how long to wait.
- **Security headers.** A per-request nonce Content Security Policy from the new `src/proxy.ts` (no `unsafe-eval` in production, no frames), static headers from `next.config.ts`, and HSTS over HTTPS.
- **Retention.** The periods are now constants in `src/infrastructure/retention.ts` and shown read-only under "Data kept" on `/admin/settings`. Audit rows are never deleted; trash stays 30 days.
- **Backups (17.3, port).** `npm run backup`, `backup:verify` and `backup:restore`: a `pg_dump` from one snapshot, the files that snapshot refers to, and a manifest of checksums and row counts. See `docs/Backups.md`. Removed stored objects now stay in storage for 24 hours so a backup never points at a missing file.

## Migration

`0031_hardening` (generated): `is_default`, `archived_at` and `version` on priorities and resolutions (partial unique index for one default), `archived_at` and `version` on link types, and two audit indexes (organization, actor, time) and (organization, event, time). A backfill runs before the unique indexes: the priority named Medium (else the lowest rank) and the first resolution become the defaults. An upgrade test applies it over Phase 19 data.

## New permissions, events

- Permissions: `lists.manage`, `audit.view` (organization admins) and `sbu.view-audit` (SBU admins only).
- Audit events: `lists.created`, `lists.changed`, `lists.reordered`, `lists.default-changed`, `lists.archived`, `lists.restored` (each only `{list}`) and `auditing.exported` (row count, filter names, scope).

## Accepted risks

`docs/accepted-risks.md`: ADMIN-001 and ITEMS-001 each gained a Phase 20 review paragraph, as the plan (C2, C3, C4) said. These edits need your confirmation, since the file says accepted risks need owner approval.

## Validation (real results, PowerShell, 2026-12-09)

| Check | Result |
|---|---|
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run test:unit` | 51 files, 930 tests pass |
| `npm run test:integration` | 59 files; the full run had 4880 pass, 1 skipped and 1 fail (see below); the failed file was fixed and rerun with `global-lists.test.ts`: 3650 pass. The audit performance test (7 tests) passes. |
| `npx playwright test` (CI mode, production build) | **137 passed** |
| `npm run build` | succeeds |
| `npm audit --omit=dev` | 0 vulnerabilities |

Failures I found and fixed (all in tests I wrote or in lists that needed the new pages):
- The permission matrix check used a substring: key `KEY-2` is inside `KEY-25`. It now matches a whole key.
- `accounts.spec.ts` and `look-and-feel.spec.ts` page lists gained the five new pages.
- My hardening helper created SBUs named like Phase 19's helper (`Quayside`) in the shared test database; mine are now "Quayside East" and "Hillside East".
- A first full browser run in `next dev` mode failed with sign-in never hydrating (cold compile timeouts, `beforeAll` limit 30 s), and a second CI-mode run had one flaky pasted-image test that passed on rerun. The final full run is clean.

## Performance (D8, D9)

Audit viewer on 1,000,000 generated rows (sibling database): every filter I measured came back in under 200 ms; filtering by target measured 181 ms, so no extra index was needed beyond the two above. The test asserts a looser limit as a regression guard on shared hardware. I did not capture a final per-filter table from the last run, because the test's console output is intercepted by the runner.

## Deviations and things the plan did not say

1. **No browser test of a rate-limit message.** Playwright runs with `RATE_LIMITS=off`. Limits are covered by unit tests (every limit refuses, then allows with a test clock) and by integration tests.
2. **The 50-entry list limit is tested with filler rows** inserted through the owner connection.
3. **Trash stays fixed at 30 days** (D21); the retention screen only displays periods.
4. **The permission matrix list of read paths** was extended only for the audit reads (a new describe block), not rewritten.
5. **`README.md` is unchanged.**
6. **The "Phase 19 export count guard and `EXPORTS_PER_MINUTE`** were replaced by the shared export rate limit; the Phase 19 integration test was adjusted to match.
7. **Live editing origin** is not in the CSP, because there is no collaboration server in this product.
8. **No manual backup against the dev database.** The integration test restores into a second database and file store (disk and S3 paths) and checks damaged-backup and non-empty-target refusals.

## Moving an existing install

1. Run `npm run db:migrate` (applies `0031` and re-applies roles). A running dev database needs this before the new code starts, or screens that read priorities fail with a missing-column error.
2. Behind a proxy, set `TRUSTED_PROXY_HOPS` to the number of proxies; otherwise every person may share one address. Startup warns when the address may be forged.
3. Install PostgreSQL 17 client tools for backups and set `POSTGRES_BIN_DIR` if they are not on the path. `RATE_LIMITS=off` is refused unless the base URL is on loopback.
4. The new headers need no setting. Check any embedding or external script you added yourself against the CSP.
5. Schedule backups as described in `docs/Backups.md`.

## After review

- The item page failed on a dev database that had not been migrated (the test runs build their own database); `npm run db:migrate` fixed it.
- Opening the dev server by a plain-HTTP network address broke `crypto.randomUUID`; client components now use `newRequestKey()` (`src/components/request-key.ts`). Use `npm run dev:network` for a network address.
- A CI-only contrast failure in `reports-dashboards.spec.ts` was a timing race after a scheme switch; the helper now settles styles first.

Phase 21 is not started.
