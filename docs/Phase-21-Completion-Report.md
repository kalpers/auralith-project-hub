# Phase 21 Completion Report

**Status: approved by the owner, 2026-12-12, with R1 to R4 as recommended.** The speed gap is recorded and is to be measured again on separate machines (R1). Running several web processes waits for that measurement (R2). The live events after removal are to be checked again there (R3). ITEMS-001's review is recorded in `docs/accepted-risks.md` (R4). The plan (`docs/Phase-21-Validation-Implementation-Plan.md`) was approved on 2026-12-10 as recommended (C1 to C4, D1 to D15). The canonical scenario, the load driver, the data builder and the coverage checks were committed in `0eea81e`. Two fixes the first load runs found were committed with later phases: the outbox claim fix in `dcb8625` and the PostgreSQL JIT fix in `cd45c50`. This report covers those and the changes made on 2026-12-12, which are not committed.

## Summary

- **The canonical scenario passes in a browser.** `tests/e2e/canonical-scenario.spec.ts` walks all of `README.md` 10, step by step. It runs in the normal Playwright run and in CI (D1 to D4).
- **The 100-person run on 100,000 items does not meet its speed targets on this machine.** Speed is about 3 times better than the first run, and the machine now handles twice the work. The error rate, connections, memory and removal checks all pass. What's left is CPU: the 4-core laptop runs the driver (3 cores), PostgreSQL (up to 5) and the web process (one full thread) at once. This needs your decision (see Decisions for the owner).
- **Access held under load.** No response carried any content a person may not view. The only leak reports are ID-only live events that reached people already removed, while the machine was saturated (see Findings 5).

## What was built (committed in `0eea81e`)

- **Canonical scenario (D1 to D4):** 10 steps, each named after a sentence of `README.md` 10, plus a final check that no screen broke the content policy or logged an error. Two browser contexts share the board; a third covers access loss.
- **Load data (D5):** `npm run load:data` builds 200 people, 4 SBUs with 4 groups each, 30 projects and 100,000 items through the app's own commands, with comments, work logs, links, attachments, 3,000 group-restricted items and 500 sealed items. It takes about 4 hours and is kept as a backup.
- **Load run (D6 to D9):** `npm run load` restores the backup, starts the production build, then runs a 5-minute ramp, 20 minutes steady, 5 minutes of 100 extra people and a 2-minute settle. Each person sends its own `X-Forwarded-For`, and rate limits stay on. Each response is checked for leaks, and 5 writers are removed mid-run.
- **Guards (D10):** loopback only, on a database ending `_load_test`. A one-minute smoke version runs in the browser tests (`tests/e2e/load-smoke.spec.ts`).
- **Other checks (D14):**
  - a fresh-install test of the CLI steps (`tests/integration/database/fresh-install.test.ts`);
  - a route coverage check (`src/app/read-path-coverage.test.ts`): every route and page is in the permission matrix or marked as having no data.
- **Docs (D13):** `docs/Load-Testing.md`.

## Findings and fixes

| # | Found | Fix | Where |
|---|---|---|---|
| 1 | Claiming outbox events was a full-table scan: 90 to 300 ms at 288,000 rows. | Two index lookups, expired leases first. Test added. | `src/infrastructure/outbox/dispatch-outbox.ts` (committed in `dcb8625`) |
| 2 | PostgreSQL JIT compiled about 1,090 functions per permission query: 721 of a 764 ms statement. | JIT off on the app's connections (`connection: { jit: "off" }`). Test added. | `src/db/index.ts` (committed in `cd45c50`) |
| 3 | Every item filter built the reader's whole viewable set (about 29,000 of 100,000 items) for each query, about 500 ms under load. | `itemFilter` now checks row by row: the reader's projects are worked out once, then each row is checked against them and its restriction. `itemAccess` and `itemFilter` share one restriction check, so they can't drift apart. Same answers on every query shape and person tested; see the table below. No new table, so D12 holds. | `src/modules/permissions/item-access.ts` |
| 4 | Epic progress, release progress, reports and the timeline did the same within a project. Epic progress went from 45 to 10 ms on the 100,000-item data. | They use `itemFilter(..., projectId)`. Three uses that match IDs from other tables (component counts, the epic check, the subtask count) keep the list form, which runs once per query. | `hierarchy.ts`, `releases.ts`, `reports.ts`, `timeline.ts` |
| 5 | The driver's token pattern `rg(\d+)z` had no word boundaries, so random text in a page (a nonce or a file hash) could match it. That was the likely source of one "search leak" in an earlier run. | Word boundaries added, with unit tests. Each leak now records what matched and the text around it, so it can be checked by hand. | `tests/load/load-plan.ts`, `run-load.ts` |
| 6 | The runner restored the backup without migrating it. The data predates Phase 23, so every item screen failed with a missing table (a 9.9% error rate in one run, which is not counted below). | The runner applies migrations after the restore, as an upgrade would. | `tests/load/run-load.ts` |

Item filter, before and after fix 3, on the 100,000-item data with nothing else running (median of 5; 4 people, including one SBU admin; same rows every time):

| Query | Before | After |
|---|---|---|
| Search page (50 rows) | 119 to 152 ms | 46 to 59 ms |
| Search count | 105 to 128 ms | 58 to 66 ms |
| Text search | 360 to 555 ms | 59 to 78 ms |
| Status count gadget | 105 to 144 ms | 62 to 69 ms |
| Board (one sprint) | 9 to 11 ms | 8 to 10 ms |

**Checked against the driver's model:** for each of the 200 people in the run, the items the database lets them view among the 3,500 hidden ones match the driver's model exactly, after the 5 removals. The only differences are the "keeper", who isn't in the run and alone may view the sealed items, as intended.

## Load results (D8)

Three full runs on the same data. Steady period, 95th percentile in ms:

| Step | Run 1, before fixes 2 to 6 | Run 2, JIT off | Run 3, all fixes | Target |
|---|---|---|---|---|
| Board | 47,088 | 20,360 | 14,000 | 1,000 |
| Item screen | 96,253 | 39,262 | 31,028 | 1,000 |
| Search | 46,026 | 19,544 | 14,739 | 1,000 |
| Backlog | 48,029 | 20,514 | 15,380 | 1,000 |
| Dashboard | 55,870 | 24,645 | 18,777 | 1,000 |
| Home | 37,528 | 17,304 | 12,185 | 1,000 |
| Notifications | 40,101 | 14,823 | 11,245 | 1,000 |
| Move a card | 64,236 | 25,339 | 19,056 | 2,000 |
| Comment | 102,057 | 44,772 | 35,804 | 2,000 |
| Edit a field | 110,477 | 48,653 | 38,586 | 2,000 |
| Board live event delay | 28,363 | 12,778 | 8,858 | 2,000 |
| Steps done in the steady period | 3,462 | 6,800 | 6,781 | |

Run 3 against every criterion (results in `.local/load/results/2026-12-12T16-59-03-984Z`):

| Criterion | Target | Measured | Met |
|---|---|---|---|
| Screens and reads, 95th percentile | ≤ 1,000 ms | 6,083 (live refetch) to 31,028 (item screen) ms | **No** |
| Writes, 95th percentile | ≤ 2,000 ms | 10,691 (sign-in) to 38,586 (edit a field) ms | **No** |
| Board live event delay, 95th percentile | ≤ 2,000 ms | 8,858 ms over 611 events | **No** |
| Errors, not counting 429s and deliberate refusals | < 0.5% | 10 of 6,781 (0.15%) | Yes |
| Hidden content received | 0 | 7, all ID-only live events to removed people (Findings 5) | **No** |
| Removed people: stream closed, next write refused | all 5 | closed after 7 to 31 s, all refused | Yes |
| Database connections | < 100 | 14 at most | Yes |
| Memory growth over the steady period | ≤ 25% | web 2.8% | Yes |

Background work: exports took 9.4 s at the 95th percentile with no failures. Bulk edits (20 items) took 50 s, and imports (5 rows) 135 s, waiting in the shared job queue. When people stopped, 700 outbox events were waiting; all were done after 163 s.

**Where the time goes.** In run 3:

- The web process sat at its one thread's limit (1.04 cores) through the steady period.
- PostgreSQL peaked at 5.1 cores (11.3 in run 1).
- The driver and its browsers took 3.1 cores.
- The machine is an Intel i7-8550U: 4 cores, 8 threads, 15 W.
- Only two query shapes still average over 200 ms (filtered search pages and their counts, about 300 to 450 ms under load against about 60 ms on an idle machine).

Most of the remaining time is waiting for CPU, in the web process's single thread and on a shared machine. The Knowledge Hub found the same on this laptop in its Phase 18 (screens at 4.3 s at the 95th percentile, with lighter pages), and measured again on separate machines.

## Findings 5: live events after removal

In run 3, 7 live events reached the 5 removed writers 1.6 to 21 s after their removal committed. Each was an `item.changed` event with an item ID only, no content, as the live rules require. Every one of those streams then closed and the person's next write was refused, so their access was really gone.

The hub checks access when the event arrives, before sending it. A delivery after removal means that check read the database just before the removal committed, and the message then waited in the web process's backlog. Item screens were taking 31 s at the time, so that backlog was large. This is the likely cause, but not proven. The live hub tests cover each part on an idle machine:

- events go only to readers who can view the item;
- a member's streams close when they leave the SBU.

No test sends an event in the moment just after a removal. Run 1 had 21 such events and an open stream for 3 of the 5 people; run 3 had 7 and none open.

## Canonical scenario (D2)

| # | Sentence of `README.md` 10 | Result |
|---|---|---|
| 1 | An SBU admin creates a Scrum project | Passes |
| 2 | A lead adds an epic and stories, ranks the backlog, plans and starts a sprint | Passes |
| 3 | Two developers drag cards; each sees the other's moves live | Passes |
| 4 | A move the workflow forbids is refused with the reason | Passes |
| 5 | A reader finds a story with the filter language and comments; the assignee is notified | Passes |
| 6 | A bug restricted to a group disappears for the reader from the board, search, a shared dashboard gadget, burndown, release notes, notifications and CSV export, with hidden answered as missing | Passes |
| 7 | A developer loses access mid-sprint; their board stops updating and their next change is refused | Passes |
| 8 | The sprint completes; unfinished items return to the backlog; burndown and velocity show it | Passes |
| 9 | A story moves to a project in another SBU, gets a new key, and its old key redirects | Passes |
| 10 | The audit log shows each permission change | Passes |
| D4 | No content policy breaks or unexpected console errors on any screen | Passes |

## Validation

Run on 2026-12-12 on Windows 11, Node 26.13.0, PostgreSQL 17, in PowerShell:

- `npm run lint`: passed.
- `npm run typecheck`: passed.
- Unit: 1,001 passed.
- Integration: 5,077 passed, 1 skipped (ClamAV). An earlier full run had one 20 s timeout in the import test while I was querying the load database alongside it; that file passed alone, and the clean rerun above passed in full.
- Permission matrix alone: 4,495 passed.
- Playwright (production build, `CI=true`): 153 passed in 34.7 minutes, including the canonical scenario and the load smoke run.
- `npm run build`: passed.
- `npm audit --omit=dev`: 0 vulnerabilities.
- Full load run: done three times, results above.

## Differences from the plan

- **The smoke run is a browser spec, not an integration test (D10).** CI builds the app after the integration tests, and the driver needs the build.
- **D9 removal is from the SBU, not a group.** Project access in the data comes from SBU roles, so removing someone from a group would not take away their access.
- **Hidden items' 404s echo the requested key in route data, as missing items' 404s do.** The driver removes the key the person asked for before checking a response for leaks; it tells them nothing they didn't send.
- **No migration `0032_*` (D12).** No index proved necessary. The reporter query's full-table scan (25 ms) is the planner's choice: an index exists.
- **Fixes 3 and 4 change product code.** They change performance only, not who sees what. They are covered by the permission matrix and the 200-person model check.

## Decisions for the owner

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| R1 | The D8 speed targets aren't met on this laptop. | **Accept the gap for now, record it, and measure again on separate machines: the app and PostgreSQL on a server, the driver elsewhere. The Phase 22 AWS walk-through is a natural place for it.** | The Knowledge Hub's precedent. The remaining time is CPU contention on one machine; a verdict needs a server that doesn't also host the driver and its browsers. |
| R2 | The web process uses one Node thread and is now a limit. | **No change in this phase.** If the separate-machine measurement still misses, options include several web processes behind the proxy (each has its own live hub and already listens to PostgreSQL), or profiling the item screen. That is an architecture change, which D11 brings to you. | `README.md` 2 forbids new infrastructure without approval. |
| R3 | 7 ID-only live events reached removed people under saturation (Findings 5). | **Check again in the separate-machine run. If it appears on an unloaded server, hold item events for a person's streams while an access recheck is pending.** | No content leaked, every stream closed, and every write was refused. The cause is likely the backlog, but not proven. |
| R4 | C4: ITEMS-001 review (exports capped at 5,000 rows). | **Record it in `docs/accepted-risks.md` as "reviewed in Phase 21, kept unchanged", if you approve.** Exports took 9.4 s at the 95th percentile under load, with no failures. | The trigger names this phase. Accepted-risk entries need your approval. |
