# Phase 21: Full End-to-End and Load Validation Implementation Plan

**Status: approved by the owner, 2026-12-10, as recommended (C1 to C4, D1 to D15).**

## Purpose

The Roadmap lists no new feature areas for this phase. It proves the whole product against `README.md` 10:

- the **canonical scenario**, end to end, in a browser, as one test with the live-update, permission and audit claims checked at each step;
- the **load test**: 100 users at once on 100,000 work items, with the problems it finds fixed or recorded.

Nothing new is built for users. Fixes to defects the validation finds are in scope; new features and anything from Phase 22 (production Compose, AWS guide, contributor docs) and Phase 23 (Jira import) are not.

## Starting state (checked 2026-12-10, recheck before coding)

- `main` at `7cd4d4c`, tree clean. Phase 20 accepted.
- Playwright: 20 spec files, 137 tests, one worker, shared test database, `RATE_LIMITS=off`. CI runs the production build. Several specs already cover parts of the scenario (boards, backlog, search, lifecycle, reports), but **no single test walks the whole canonical scenario**, and none uses two browsers on one board for a full sprint.
- Performance tests exist per area (audit, home, import/export, lifecycle, releases, reports, search), each on its own generated data. **No whole-app load test and no 100,000-item data set.**
- `npm run demo:seed` builds small demo data (`src/cli/demo-data/`). Rate limits (Phase 20) are in memory per process, and `RATE_LIMITS=off` is refused unless the base URL is on loopback.
- Backups exist (`npm run backup`, `backup:restore`) and can store a built data set.
- Nothing in `package.json` is named `load`. No `docs/Load-Testing.md`.

## Port from the Knowledge Hub

Read in `../auralith-knowledge-hub`: its Phase 18 plan and completion report, `docs/Load-Testing.md`, and `tests/load/*` (`run-load.ts`, `load-plan.ts`, `load-data.ts`, `make-data.ts`, `http-person.ts`, `browser-person.ts`, `stats.ts`, `resources.ts`, with `stats.test.ts` and `load-plan.test.ts`).

| Part | Copied (renamed, retested here) | Changed | Left out |
|---|---|---|---|
| Driver | Phases (ramp, steady, step beyond, settle), people as plain HTTP clients plus a few headless browsers, per-person `X-Forwarded-For`, trusted-proxy setting, `stats` (percentiles, error rates), resource sampling, results folder, backup-then-restore before each run, loopback-only and `_load_test`-database-only guards | Actions are this product's (D4); data builder uses this app's commands and its 100,000 items (D2, D3); leak canary and the access checks follow this product's restrictions and SBU/group access | Collaborative page editing, 12-editor cursor traffic, space copy, page versions, the collaboration process |
| Data builder | Build through the app's own commands, keep as a backup, record who may view what in `data.json`, random password per build | Items, boards, sprints, comments, restricted items, SBUs, groups, projects; no pages or spaces | Pages, spaces, labels on pages |
| Docs | `Load-Testing.md` structure | New numbers and commands | — |

Nothing is imported from the Knowledge Hub at run time.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | `CLAUDE.md` rule 5 and the work protocol: the canonical scenario says "a developer loses access mid-sprint; their board stops updating **and their next change is refused**". Phase 5 and Phase 7 built live-stream closing on removal; I have not yet re-verified every route end to end. If the validation finds a gap, fixing it is a defect fix, not a feature. | **Treat every mismatch between `README.md` 10 and behaviour as a defect to fix in this phase, listed in the report with its fix. If a fix would change an approved feature or a decision, stop and ask.** | The validation exists to find these. |
| C2 | Rate limits are per process and per address. A load test from one machine sends 100 people's traffic from one address, which would trigger the address limits (600 requests a minute) and falsify the result. | **Each simulated person sends its own `X-Forwarded-For`, and the load run sets `TRUSTED_PROXY_HOPS=1`, as in the Knowledge Hub. Rate limits stay on during the load run.** | Tests the real configuration, including the limits, as the Knowledge Hub did. |
| C3 | A 100,000-item data set built through the app's commands takes hours; building by direct SQL is fast but could produce data the app would never make (and skip history, ranks and keys). | **Build through the app's own domain commands, once, and keep the result as a backup restored before each run (D2).** | The Knowledge Hub learned that unrealistic data hides problems. |
| C4 | ITEMS-001 review trigger: "background exports of more than 5,000 rows … (Phase 21 or later)". The load test exercises exports. | **No change: exports stay capped at 5,000 rows and refused over the cap without a count. Record the review in `accepted-risks.md` only with your approval, as "reviewed, kept unchanged".** | The trigger names this phase, so it needs a recorded look, not a change. |

## Decisions for the owner

### Canonical scenario (browser)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How is the scenario tested? | **One new Playwright file, `tests/e2e/canonical-scenario.spec.ts`, as a serial sequence of steps in one test file, each step named after a sentence of `README.md` 10, using two (and for access loss, three) browser contexts on the same project. It uses only the real screens and real sign-ins; setup is limited to creating the accounts and SBU membership through the existing test helpers.** | The scenario is a story whose steps depend on each other, and the claim is that it works through the UI. |
| D2 | What does it check? | **Each of the 12 sentences: Scrum project from the SBU admin; epic and stories; ranked backlog; sprint planned and started; two developers each see the other's drag live; a forbidden move refused with the reason; a reader finds a story with the filter language and comments, and the assignee gets a notification; a bug restricted to a group disappears for the reader from the board, search, a shared dashboard gadget, burndown count, release notes, notifications and CSV export (each checked, every one with hidden equals missing); a developer removed mid-sprint stops getting board updates and their next change is refused; sprint completion returns unfinished items to the backlog and burndown and velocity show it; a story moves to a project in another SBU with a new key and the old key redirects; the audit viewer shows every permission change.** | The README's canonical scenario, with the hidden-item claims verified on every path it names. |
| D3 | Where does it run? | **In the normal Playwright run and CI (same config), with rate limits off like the other specs.** | It is the regression guard for the whole contract. |
| D4 | Accessibility and console checks? | **The scenario fails on any CSP violation or unexpected console error, as Phase 20's browser tests do. No new accessibility rules (Phase 3 and 20 checks stay).** | Cheap extra signal; avoids scope growth. |

### Load test

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D5 | Data set? | **`npm run load:data` builds, in a sibling database `auralith_projects_load_test` with files under `.local/load/`, through the app's commands: 200 people, 4 SBUs with 4 groups each, 30 projects (a mix of Scrum and Kanban; 10 Scrum with 3 completed sprints and 1 active), **100,000 work items** (about 10% epics and subtasks, links, custom fields on a third, labels, versions and components), 150,000 comments, 20,000 work logs, 2,000 attachments, 3,000 restricted items (to a group), 500 "sealed" items nobody in the run may view (leak canary word `quillfeather`), watches, notifications, saved filters, dashboards. Kept as a backup, restored before every run. A small set (`--items 1000 --people 40 --suffix try`) for quick checks.** | `README.md` 10: 100 users at once on 100,000 items. The sealed items give a pass/fail leak check. |
| D6 | The run? | **`npm run load`: restores the backup into a fresh database, starts the production build on 3200 with `TRUSTED_PROXY_HOPS=1` and rate limits on, then: ramp 5 min (100 people sign in), steady 20 min (all 100), step beyond 5 min (100 more), settle 2 min. Options mirror the Knowledge Hub's.** | Same method that worked there; fits one machine. |
| D7 | Who does what? | **Of the 100 steady people: 60 HTTP readers (board 25%, item screen 20%, list/search with the filter language 20%, backlog 10%, dashboard/gadgets 10%, Home 10%, notifications 5%) waiting 5 to 20 s between steps; 20 HTTP writers (transition via board drag, edit field, comment, log work, create item, rank backlog, 1 action every 5 to 15 s); 10 in headless Chromium using real screens with open live streams on boards; 6 sprint leads (start/complete sprints on separate projects once in the run); 4 running exports, bulk edits and CSV imports (small) at the allowed rates. 30 people watch live boards (live stream) so fan-out is measured.** | Covers every read path, the write path with live fan-out, and the background jobs, at 10 to 100 users per the README. |
| D8 | What is measured and what must pass? | **Per action: count, errors, p50, p95, p99. System: process CPU and memory, database connections, slow queries (`pg_stat_statements` if available, else `log_min_duration_statement` 200 ms through a session setting), outbox lag, live-event delivery delay, background job queue. Pass targets: p95 ≤ 1 s for screens and reads, ≤ 2 s for writes, board live-event delay p95 ≤ 2 s (4.6 asks for "a couple of seconds"), error rate (excluding rate-limited 429s and deliberate refusals) under 0.5%, zero leaks of the canary word or of a restricted item to someone who may not view it, no connection exhaustion, memory not growing by more than 25% over the steady phase. Targets are reported as measured; a miss is analysed and fixed or raised with you, never hidden by changing the target.** | Targets are concrete enough to pass or fail. The 4.6 "couple of seconds" becomes a number. |
| D9 | Leak and access checks during load? | **Every response for the sealed items and every restricted item is checked: any response body for a person not allowed to view that holds the canary word or a sealed key counts as a leak and fails the run. 5 people lose access mid-run (removed from the project's group); the driver checks their streams close and their next write is refused.** | The permission rules must hold under load, not just in tests. |
| D10 | Where does it run, and in CI? | **By hand on a developer machine, loopback only, only on a database ending `_load_test`, never in CI. A small smoke version (`--users 10 --minutes 1`) runs in an integration test to keep the driver working.** | The full run takes about 35 minutes plus the build. Guard matches the Knowledge Hub. |
| D11 | Fixing what the run finds? | **Fix performance defects that are cheap and safe (missing indexes through a generated migration, N+1 queries, an unbounded list, live fan-out that rechecks access per event, a slow count). Anything that needs an architecture change (a cache, a second process, a different approach to live updates) is raised for your decision first, with options.** | `README.md` 2 forbids new infrastructure without approval. |
| D12 | New migration? | **Only for indexes the run proves are needed, generated and reviewed, as one migration `0032_*`. No new tables.** | Phase 20's rule. |
| D13 | Documentation? | **`docs/Load-Testing.md` (how to run it, what it needs, how to read results), and the results table and canonical-scenario table in the completion report. `README.md` is unchanged.** | Same as the Knowledge Hub. |

### Other validation

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D14 | Other whole-product checks? | **(a) A fresh-install check: new database, `db:migrate`, `db:seed`, `admin:create`, sign in, in one integration test of the CLI steps; (b) an upgrade check: the Phase 20 completion state is already tested per migration, so I rerun the full migration chain from empty and compare to the schema (CI already does this with `drizzle-kit generate`); (c) the permission matrix gets a final **coverage check**: a unit test lists every route and page and fails if one is neither in the matrix nor marked public. ** | Cheap, and the third catches a read path added without a matrix entry, which `CLAUDE.md` requires. |
| D15 | Packages? | **None added.** | Node, Playwright, PostgreSQL and the app's own code are enough. |

## Permission matrix and tests

- No new product read path. The coverage check (D14c) makes the matrix complete.
- The load driver's leak checks (D9) are the new "every response" access check, under load.
- **Unit:** load plan (phase timing, action mix), stats (percentiles), the route coverage check.
- **Integration:** fresh install CLI path; driver smoke run (10 people, 1 minute, small set) with leak and revoke checks; loopback and `_load_test` guards refuse anything else.
- **Playwright:** the canonical scenario (D1, D2).
- **Measured, by hand:** the full load run (D6 to D8), reported with real numbers and what was fixed.

## Validation checklist

- [ ] `npm run lint`, `npm run typecheck`
- [ ] Unit, integration and Playwright tests (run in PowerShell), including the canonical scenario
- [ ] `npm run build`
- [ ] `npm audit --omit=dev`
- [ ] `npm run load:data` and a full `npm run load`, results saved and summarized
- [ ] Defects found listed with fixes, and anything unfixed listed with your decision needed
- [ ] `docs/Phase-21-Completion-Report.md`, then stop for owner review
