# Phase 8 Completion Report

**Status: accepted by the owner, 2026-12-03. Committed as `7b2bd8d`; CI passed.**

## Summary

Scrum projects now have a backlog and sprints, items have estimates, and Kanban boards can keep a backlog off the board.

- **Backlog screen.** `/projects/KEY/backlog`, under "Backlog" in the project sidebar, shows the running sprint, then planned sprints in order, then the backlog. Each section lists the reader's visible standard items other than epics, ranked with the board's rank. Each section heading shows its item count, estimate total and how many items have no estimate. Done items leave the backlog. Items that weren't Done when their sprint completed come back to it.
- **Planning.** People with "Edit items" can move items between sections and rank them in three ways: dragging (wide screens), each row's menu (every screen, and the keyboard path), and selecting several rows and moving them together (up to 100). Subtasks follow their parent. Epics never go into sprints. A "Create in …" line at the bottom of each section makes an item there.
- **Sprints.** People with "Manage sprints" create, rename, re-date, reorder and delete planned sprints. They also start a sprint (one at a time, with both dates) and complete it. Completing moves every item that isn't Done to the backlog, to a planned sprint or to a new sprint, and Done items stay as the sprint's record. Limits: 20 planned sprints, 300 items per sprint.
- **Scrum board.** The board now shows the running sprint: its items and their subtasks. Its header gives the name, dates, time left and goal, and "Complete sprint" for sprint managers. With no running sprint, the board says so and links to the backlog.
- **Estimates.** A number from 0 to 9,999.99 on each item, shown as story points or hours as the project chooses. It can be set in the create form and on the item screen, and the backlog totals it. The item screen also shows the item's sprint and lets editors change it.
- **Kanban backlog.** A board setting "Use a backlog" takes the first column off the board. Its items wait on the Backlog screen, ranked, and each row's menu has "Move to the board".
- **Live updates.** An item event now makes an open board or backlog refetch just that card or row through an access-checked read (D23, your decision on the Phase 7 report). Sprint changes send a new content-free project event, `sprint`.

C1 to C4 and D1 to D23 were built as approved on 2026-12-03. Details decided while building are under Architectural decisions.

Nothing was ported. The Knowledge Hub has no sprints or backlog.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. No new packages (D22).

## Policies

- **Visibility (README 6).**
  - The backlog's rows, section totals and match counts, the board's cards and counts, and the sprint header's done and not-done counts all hold only items the reader can view.
  - A one-card or one-row read (`getBoardCard`, `getBacklogRow`) returns no card or row for an item that is hidden, missing or filtered out. Readers get the same answer in all three cases.
  - Everyone else gets `not_found` for the project, as for a missing one.
  - Sprint names and dates are visible to anyone who can browse the project.
- **Hidden items move with the sprint (C2).** Completing a sprint or deleting a planned one moves every unfinished item in it, restricted ones included. Each moved item gets a history row. The person completing it sees counts of what they can view only, so nothing is revealed.
- **Permissions (D4).**
  - Viewing: `project.browse`.
  - Sprint commands: `sprints.manage`, which only administrators have by default.
  - Planning items into and out of sprints and ranking: `items.edit` on every item moved. One refusal refuses the whole move.
  - Creating an item straight into a sprint needs `items.create` and `items.edit`.
  - Sprints in a project that isn't Scrum are not found.
- **Commands and locks.**
  - `planItems` (`src/workflows/plan-items.ts`) and `completeSprint` (`src/workflows/complete-sprint.ts`) each run in one transaction with one idempotency key. So does `startSprint`.
  - The lock order is always: the project's rank lock, then the sprint row, then the project row (only when a sprint is created), then item rows sorted by ID. `createItem` locks the sprint before it bumps the project's item counter.
  - The sprint cap and the planned-sprint cap are checked under those locks. A partial unique index enforces one active sprint per project, and a lost race is reported as "another sprint is running".
- **Records for later reports (C4).** Every change to an item's sprint or estimate writes a history row, including at creation. Phase 16 can rebuild what each sprint held and when. A deleted sprint is kept, marked deleted, so history can still name it.
- **Audit (D20).** `sprints.started`, `sprints.completed` (items moved, destination kind, next sprint ID) and `sprints.deleted` (items moved). They hold IDs and counts, never names or goals. `boards.updated` now also records whether the backlog setting is on.
- **Live updates (D18, D23).**
  - Moves and planning send the usual item `updated` events, which are rechecked for each reader.
  - Sprint commands send the project event `sprint`, which carries no IDs.
  - Every event is sent after commit.
  - On an item event, the board and backlog call the one-card or one-row read. If it fails they fall back to a full refresh.
- **No notices (C3).** Starting and completing sprints send live events only. Phase 13 adds notices.

## Architectural decisions

As approved in `docs/Phase-8-Backlog-Sprints-Implementation-Plan.md`. Details decided while building:

- **The sprint lock in `planItems` is limited to the item's project.** The lock is taken before authorization, so I added this while writing the permission matrix. Without it, a request naming another project's sprint could briefly lock that row. It returned nothing, but there was no reason to allow it.
- **Changing an item's type to Epic takes it out of a planned or running sprint**, with its own history row. Epics can't be in sprints (D2), and refusing the type change would have been a surprise. A sprint lock was dropped from this path, because it would have taken locks in the opposite order from planning.
- **`projectHasBacklog` answers false instead of refusing.** It decides whether the sidebar shows "Backlog", and the sidebar is drawn for every project screen. It is left out of the project matrix's every-operation list. Instead, the matrix checks it on its own for every kind of actor: true only for people who can browse the project, and false for a missing project.
- **The audit for a board save always records `backlogEnabled`**, on or off, so an audit row says what the setting became.
- **The board's live reader moved into `BoardView`**, so it can patch one card and the column counts in place (D23).

## Migrations

| Migration | Contents |
|---|---|
| `0014_backlog_and_sprints` | The `sprints` table with checks on state, name, goal, dates (both or neither, end within 365 days of start), lifecycle and soft deletion, and the partial unique index `sprints_one_active_unique`. `work_items.sprint_id` (indexed) and `estimate` (`numeric(6,2)`, 0 to 9,999.99). `projects.estimate_unit` (default `points`). `boards.backlog_enabled` (default false, Kanban only). The history field check rebuilt with `estimate` and `sprint`. Generated. |

Reviewed and applied to the development database with `npm run db:migrate`. `phase-8-upgrade.test.ts` tests it over Phase 7 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; `/projects/[key]/backlog` is listed |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's findings |
| `npm run test:unit` | 450 passed (25 files) |
| `npm run test:integration` | 1,841 passed (24 files) |
| `npm run test:e2e` with `CI=1` against the production build | 51 passed, no retries |
| `npm run test:e2e` against `next dev` | 51 passed in the last full run. The run before it stopped at the first test with the stale `.next/dev` sign-in reload loop. Deleting `.next/dev` fixed it, as in Phases 5 to 7. Running one spec alone against a cold `next dev` timed out in `beforeAll` while pages compiled. This happened for both `backlog.spec.ts` and the unchanged `boards.spec.ts`. The full suite, whose first spec warms the server, passes |
| Server log | Three "The destination stream errored while writing data" lines from `next dev` during the browser run. All tests passed, and they appear to be live streams closed by page navigation. I haven't confirmed whether earlier phases printed them too |
| `db:generate` | No changes; migration reviewed |
| Permission matrix | `item-matrix.test.ts`, 902 tests, up from 727. It now covers the backlog, one-row and one-card reads, every sprint command, `planItems` and `completeSprint`, and `planItems` on a restricted item. `planItems` joins the exact comparison of hidden and missing items. A new test checks that one-card and one-row reads answer the same for hidden and missing items. For each kind of actor, the backlog must hold exactly their item list and the board exactly the running sprint's section. Their totals must agree too. The test still fails if an operation is exported without an entry. `project-matrix.test.ts` checks the sidebar's backlog answer for every kind of actor |
| Rules broken on purpose | Removing the visibility filter from the backlog query failed 8 matrix tests: 6 "board and backlog agree" tests and 2 one-row tests. I restored the file from a copy and compared the two byte for byte |
| Names in audit, outbox, jobs and logs | After the full browser run, none of the 87 audit rows (2 sprint events, 2 board saves), the outbox rows or the job rows held an item summary, sprint name or goal the tests typed. The sprint-deletion integration test also checks that the audit row doesn't hold the sprint's name. The new code writes no logs |
| Theme tokens | No new tokens or raw colors. The running sprint's badge uses `accent` |
| Atlassian names, icons, colors or copy | None in `src/`. The sidebar icon is Lucide's `ListOrdered` |
| Rules in `CLAUDE.md` | No `process.env`, Drizzle or `@/db` imports in `src/app` or `src/components` |
| Secrets | None in the changed and new files |
| CI | Passed on `7b2bd8d` |

## Tests executed

- **Unit:**
  - `sprint-rules.test.ts` (13): names and goals; suggested names; day arithmetic across years; date rules (both or neither, order, a year at most, real days); time left; where items may be planned; what is unfinished; totals in exact cents; estimates (parsing and display); the backlog's address; search by number, key or words, with LIKE wildcards escaped.
  - `board-rules.test.ts` (+1): "Use a backlog" needs a Kanban board with at least two columns.
- **Integration:**
  - Sprints (`sprints.test.ts`, 18 tests):
    - suggested names; only sprint managers create sprints; 21 planned refused; editing; stale versions; bad dates; reordering;
    - deleting with items, hidden ones included, back to the backlog, with history and a name-free audit row;
    - starting needs dates; one running sprint; one start per request key; members refused;
    - planning by menu order and position, back to the backlog, with history; idempotent retries; viewers, epics, subtasks, empty and duplicate lists, and missing items refused;
    - subtasks follow their parent's sprint; creating into a sprint; 300 items, hidden ones counted, refused;
    - completing to the backlog, to a planned sprint and to a new sprint placed first, hidden items included, Done items kept, with audit details and history, and one new sprint for a retried request;
    - completing refused into itself, with a stale version, and by members;
    - estimates on create and edit with conflicts and validation, totals per section, and history;
    - search by words, number and key; Only mine with match counts; the one-row read with a filter;
    - Done items leave the backlog; Basic and plain Kanban projects have none;
    - the Scrum board is empty without a sprint and shows the sprint's items and subtasks; the one-card read returns nothing for an item outside the sprint;
    - the Kanban backlog takes the first column off the board and ranks it; ranking needs a position; Scrum boards refuse the setting.
  - Boards: the Done-cutoff test now runs the Scrum half inside a running sprint. The settings audit includes `backlogEnabled`.
  - Live hub (1 more test): sprint creation and start refresh project streams with no IDs. Planning sends `item.changed` to readers who can view each item, and never names a hidden item to others.
  - Upgrade (`phase-8-upgrade.test.ts`): Phase 7 migrations and data, then Phase 8. Items, ranks, statuses and boards are unchanged. The new fields are empty and projects count in points. History is kept and takes the new fields. The estimate check, the backlog check and the one-running-sprint index hold.
  - The table list includes `sprints`. Every earlier test passes.
- **Browser (`backlog.spec.ts`, 5 tests):**
  - A member opens Backlog from the sidebar, makes three items with the inline create line, and sees no "Create sprint". The board says no sprint is running.
  - An administrator creates a sprint and plans items three ways: a row's menu, selecting a row, and dragging. Another browser sees each change within 2 seconds. "To the top" ranks within the sprint.
  - Starting the sprint with a goal: a member's open board shows the header (name, goal, "14 days left") and the three cards, and offers no "Complete sprint". axe passes.
  - A member finishes one item from the card menu. The administrator completes the sprint to the backlog, and the counts read "1 item done, 2 items not done". The board empties, the backlog gets the two unfinished items, and the item's history says it moved to the backlog.
  - axe passes on the backlog. At 320 px there is no sideways scroll and no drag handles, rows have their menu, and axe passes.
- **Accessibility:** `look-and-feel.spec.ts` includes the backlog in its every-screen axe check in both modes and in its 320 px list. `accounts.spec.ts` lists it as needing sign-in.

## Screenshots

The look-and-feel test now saves the backlog in both modes. They aren't committed. To make them again:

```text
$env:SCREENSHOT_DIR = "<folder>"; npm run test:e2e
```

## Not tested

- In a browser:
  - the Kanban backlog and its "Move to the board" (covered by integration tests);
  - editing an estimate or sprint on the item screen;
  - a project counting in hours;
  - editing, reordering and deleting sprints, and completing to a sprint (all covered by integration tests).
- Keyboard dragging (dnd-kit's keyboard sensor). Row menus, the keyboard path, are tested.
- Two people starting sprints at the same moment. The unique index and its mapping to "another sprint is running" are in place, but no test makes the race happen.

## Remaining issues

- Running one browser spec alone against a cold `next dev` can time out in `beforeAll` while pages compile. The full suite and the production build are unaffected. Raising the hook timeout for local runs would fix it, if you want that.
- The `.next/dev` stale-cache reload loop is still there on `next dev` after source edits (Phases 5 to 8).

## Files

New: the sprint rules, module, commands, actions, schema, migration, backlog screen, sprint forms and backlog view, plus `tests/helpers/sprints.ts`, the sprint, upgrade and backlog tests, and this report. Changed: boards, work items, history, projects, permissions labels, live events, audit definitions, the sidebar, page data, the item screen and fields, the create form, board settings and view, and the existing tests named above. `git status` lists them.
