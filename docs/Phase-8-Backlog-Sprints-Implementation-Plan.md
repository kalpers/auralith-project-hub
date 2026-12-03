# Phase 8: Backlog and Sprints Implementation Plan

**Status: approved by the owner as recommended, 2026-12-03 (C1 to C4 and D1 to D23).**

## Purpose

Add the backlog and sprints (area 5) and the Scrum template's backlog (1.3): a ranked backlog for Scrum projects where subtasks follow their parent (5.1), sprints with a name, goal and dates, several planned and one active (5.2), starting a sprint with Manage sprints (5.3), completing one with a choice of where unfinished items go (5.4), estimates in story points or hours per project (5.5), and an optional backlog for Kanban projects (5.6).

The backlog uses Phase 7's rank, so ordering on the backlog and the board stays the same order (Phase 7 C4). A Scrum board narrows to the active sprint, as Phase 7 C1 promised.

This phase isn't marked "port". The Knowledge Hub has no backlog or sprints, so nothing is copied.

## Starting state, checked 2026-12-03

- `main` at `90c4c7e`, which holds your status update to `docs/Phase-7-Completion-Report.md`. Phase 7 accepted, CI passed.
- Migrations `0000` to `0013`. `work_items` has `rank` (unique per project, `collate "C"`) and `status_changed_at`, but no estimate and no sprint. Phase 5 left estimates to this phase.
- `projects.template` is `scrum`, `kanban` or `basic`. Each Scrum and Kanban project has one board (`boards.kind`). A Scrum board shows every item in a mapped status, with a line saying sprints come later (`src/app/projects/[key]/board/page.tsx`).
- `placeItem`, `lockRanks` and `BoardChangedError` (`src/modules/boards/item-ranks.ts`) place an item next to a visible neighbour. `moveCard` (`src/workflows/move-card.ts`) combines a transition and a rank change in one transaction.
- `sprints.manage` exists (Phase 4 D16), is held by Administrator and can be given to Member. Nothing enforces it yet.
- History fields are a fixed list in `item-rules.ts`, checked by the database. Editable fields are saved one at a time with the shown value (2.9).
- Live updates: the `project` topic carries item events (rechecked per reader) and content-free `workflow` and `board` events.
- Notifications (Phase 13) and reports (Phase 16) don't exist.
- `docs/accepted-risks.md`: ADMIN-001, ITEMS-001, DEV-001. None has a Phase 8 review trigger.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 2.3 lists "estimate" as a standard field and 5.5 says it is in points or hours. 9.5 (Phase 12) adds an "original estimate" in time. In an hours project these would be two fields meaning the same thing. | **Phase 8 adds one `estimate` field whose unit is the project's choice. Phase 12's plan decides how time tracking uses it; I'll recommend there that in an hours project the original estimate *is* this field, so there is never a second one.** | Gives sprints an estimate now without building time tracking early, and leaves no duplicate to undo. |
| C2 | Completing a sprint (5.4) or deleting a planned one moves every unfinished item, including restricted items the person can't view. `CLAUDE.md` says every read filters by what the reader can view, but says nothing about a command on a group changing items the actor can't see. | **Hidden items go where the visible ones go. Screens and dialogs count only items the person can view and never mention hidden ones. Each hidden item's history records the change, made by that person.** | Leaving hidden items behind would split a sprint in ways nobody can see or fix. Counting them would reveal that they exist. Membership belongs to the sprint, and the change is the one the person chose for the whole sprint. |
| C3 | Notices for "sprint started or completed in my projects" (11.2) belong to Phase 13. | **No notices in Phase 8. Starting and completing send content-free live events only. Phase 13 adds the notices.** | `CLAUDE.md`: nothing from later phases. |
| C4 | Burndown, velocity and the sprint report (14.1) are Phase 16, but they need to know what was in each sprint and when. If Phase 8 doesn't record it, it is lost. | **Record, don't report: sprint and estimate changes go into the append-only item history (as every field change already does, `README.md` 4), and sprints keep their actual start and completion instants. No report screens or summary tables.** | History already is the record. Phase 16 can rebuild any of these charts from it. |

## Decisions for the owner

### Sprints

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How are sprints stored? | **`sprints` (project, name, goal, `state` `planned`, `active` or `completed`, planned start and end dates, `started_at` and `completed_at` instants, `position` among planned sprints, `version`, `deleted_at`), with a partial unique index allowing one `active` sprint per project (5.2).** | Constrained text states, as `README.md` 8 asks. The index makes "one active" a database rule. |
| D2 | How does an item belong to a sprint? | **`work_items.sprint_id`, set only on standard items other than epics. Subtasks have none and follow their parent (5.1). An item in a completed sprint that is Done keeps it as its record. Every change writes a `sprint` history row.** | One column, one row per move. Deriving a subtask's sprint from its parent means they can never disagree. |
| D3 | Sprint rules? | **Name 1 to 80 characters, one line, suggested as "KEY Sprint N". Goal up to 500 characters of plain text. End date on or after start date, at most 365 days apart. Up to 20 planned sprints. Up to 300 items in a sprint.** | The 300 cap keeps completion to one transaction within `README.md` 7.7's "few hundred" limit. Real sprints hold far fewer. |
| D4 | Who does what? | **Viewing the backlog and sprints: `project.browse`. Creating, editing, reordering, deleting, starting and completing sprints: `sprints.manage` (5.3). Moving an item between the backlog and a sprint, or ranking it: `items.edit` on that item.** | Matches 5.3 and Phase 4. Sprint membership is a field of the item, so it follows edit rights, as ranking does (Phase 7 D12). |
| D5 | Starting a sprint? | **A planned sprint starts when no other is active. The dialog confirms name, goal and dates (start today, end in two weeks by default). An empty sprint may start. `started_at` is recorded. One transaction, one idempotency key, the sprint's `version`.** | 5.2, 5.3. `README.md` 7.5 lists sprint commands among those that take a key. |
| D6 | Completing a sprint (5.4)? | **A new command, `src/workflows/complete-sprint.ts`, in one transaction with one idempotency key: items not in a Done status move to the backlog, to a chosen planned sprint, or to a new sprint made in the same command. Done items stay. Each moved item keeps its rank and gets a `sprint` history row. The sprint records `completed_at`. The dialog shows counts the person can view (C2). A Done item with unfinished subtasks counts as done, and its subtasks stay with it.** | 5.4, and `README.md` 5 names `complete-sprint` as a workflow. |
| D7 | Deleting and reordering sprints? | **Planned sprints can be renamed, re-dated, reordered and deleted. Deleting one sends its items to the backlog and marks it deleted, so history still shows its name. The active sprint can be edited but not deleted. Completed sprints are kept and read only.** | Reports and history need completed sprints. Soft delete keeps history readable. |

### The backlog

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D8 | What does the backlog show? | **For Scrum projects, at `/projects/KEY/backlog`: the active sprint, then planned sprints in order, then the backlog. Each section lists the reader's visible standard items other than epics, by rank, with a subtask count on the parent. The backlog section leaves out Done items; it includes items left in a completed sprint that aren't Done (for example, reopened). Sprint sections show every item, Done included.** | 5.1. Epics become a panel with Phase 9's epic children. Hiding Done keeps the backlog about remaining work; Done items stay in the list view. |
| D9 | What does a row show? | **Type icon, key, summary, priority, assignee, status and estimate. Each section heading shows its visible item count and estimate total; a sprint heading also shows its dates, goal and the actions the person may take.** | The fields used when planning. Totals count only what the reader can view, as every count must. |
| D10 | Moving items? | **Drag within and between sections with `@dnd-kit/core` (already installed). Every row also has a menu: "Move to" each planned or active sprint or the backlog, and "Move up / Move down / To top / To bottom". Several rows can be selected (up to 100) and moved together. A new command, `src/workflows/plan-items.ts`, sets the sprint and rank in one transaction with one idempotency key; a refused item refuses the whole move.** | Same patterns as the board (Phase 7 D10, D13), so keyboards and phones get the menu. 100 keeps one transaction small. |
| D11 | Totals and estimates (5.5)? | **Totals add the estimates of standard items other than epics. Subtask estimates are shown but not added, so nothing is counted twice. Items with no estimate count as zero and are counted separately ("3 not estimated").** | Predictable totals. Saying how many are missing stops a total looking more complete than it is. |
| D12 | Filters and paging? | **Only mine and Recently updated (as on the board), and a text box matching key or summary, all kept in the address. Sprint sections show all their items (at most 300). The backlog section shows its first 100 rows with "Show more", up to 1,000.** | Same quick filters as the board (4.5). Paging keeps a 100,000-item project usable. |
| D13 | Creating items from the backlog? | **A "Create" line at the bottom of each section takes a type and summary and makes the item there, at the bottom. Needs `items.create`, and `items.edit` for a sprint section.** | Teams write stories while planning. It calls the existing create command. |

### Estimates

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D14 | How are estimates stored (C1)? | **`work_items.estimate`, a number from 0 to 9,999 with at most two decimals, or empty. Edited on the item screen and in the create form with `items.edit`, saved like other fields (2.9) and kept in history. Shown on backlog rows and board cards.** | One field, any template. Two decimals cover half points and quarter hours. |
| D15 | Points or hours (5.5)? | **`projects.estimate_unit`, `points` or `hours`, default points, chosen on the create project form and changed by project administrators in project settings. Changing it doesn't convert numbers, and the setting says so. Audited as `projects.updated`.** | Per project, as 5.5 says. A conversion between points and hours has no right answer. |

### Boards

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D16 | What does a Scrum board show now (Phase 7 C1)? | **Cards in the active sprint: its items and their subtasks. With no active sprint, the board says so and links to the backlog. The header shows the sprint name, goal, end date and days left, with "Complete sprint" for people with `sprints.manage`.** Existing Scrum boards show nothing until a sprint starts; the upgrade note in the completion report will say so. | 4.1 and 5.2. Completing from the board is where teams usually do it; it opens the D6 dialog. |
| D17 | Kanban backlog (5.6)? | **A Kanban board setting "Use a backlog", off by default. When on, the board's first column leaves the board and its items appear on a Backlog screen with one section, ranked the same way, with a row menu that moves an item into the next column through the move-card command. It needs at least two columns. No sprints on Kanban.** | 5.6. Teams with long queues keep them off the board but still rank them. Using move-card keeps the workflow rules. |

### Live updates, screens, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D18 | Live updates? | **The backlog listens on the project topic. Item moves send the usual item `updated` events, rechecked per reader. Sprint changes (create, edit, reorder, delete, start, complete) send a new content-free project event, `sprint`. Open backlogs and boards refresh on any of them.** | Same as the board (Phase 7 D20). Only one new event name. |
| D19 | Screens? | **Backlog, under "Backlog" in the project sidebar for Scrum projects and Kanban projects with a backlog. Sprint dialogs (create, edit, start, complete). The item screen gains Sprint (Scrum, standard items other than epics) and Estimate. The create form and project settings gain the estimate unit. Phase 3 components and tokens, axe in both modes and at 320 px.** | 5.1 to 5.6 with the existing look. |
| D20 | Audit? | **`sprints.started`, `sprints.completed` and `sprints.deleted`, with the sprint ID and counts only (items moved, where to). Never names or goals. Creating and editing sprints is in neither the audit nor history; item moves are in item history.** | Starting and completing change many items at once. Names and goals are content. |
| D21 | Existing projects and items? | **One generated migration: the `sprints` table, `work_items.sprint_id` and `estimate`, `projects.estimate_unit` (default `points`), `boards.backlog_enabled` (default false), and the history check with `sprint` and `estimate`. No backfill is needed.** Tested over Phase 7 data. | Every existing item starts in the backlog with no estimate, which is true. |
| D22 | New packages? | **None.** | dnd-kit core is already installed. |
| D23 | Board live updates (your decision on the Phase 7 report: fix it in Phase 8)? | **An item event makes an open board or backlog fetch only that item, through a new read `getBoardCard` / `getBacklogRow` that applies the same visibility, sprint, Done cutoff and column rules as the full read, and returns "not shown" for a hidden, missing or filtered-out item (removing the card or row). Counts and totals come back with it. Project events (`workflow`, `board`, `sprint`) and `restricted` events still reread everything. Both new reads join the permission matrix, and a matrix test checks they agree with the full read for every actor.** | Faster updates, as Phase 7 D20 meant. Making the one-item read answer "not shown" for hidden and missing alike keeps the rule that they look the same. |

## What is ported from the Knowledge Hub

Nothing. It has no sprints, backlog or estimates.

## Tables

| Table | Purpose |
|---|---|
| `sprints` | Project, name, goal, state, planned dates, start and completion instants, position, version, deleted time |

Also: `work_items.sprint_id` (indexed) and `estimate`; `projects.estimate_unit`; `boards.backlog_enabled`; checks on states, dates, lengths, estimates and the unit; one active sprint per project. Rules across rows (no sprint on subtasks or epics, the 300 cap, the planned sprint limit) are checked in commands and tested.

## Rules

- `sprint_id` is written only by `plan-items`, `complete-sprint`, sprint deletion and item creation.
- `status_id` is still written only by the transition command and the status move job; the Kanban backlog's "move to next column" goes through move-card.
- Every row, count, total and section comes through `itemAccess`. Sprint names, goals and dates are readable with `project.browse`.
- Live events carry IDs only, are sent after commit and rechecked per reader.
- Audit, outbox, job results and logs hold IDs and counts only, never sprint names, goals or item text.

## In scope

1. The table, columns and migration (D1, D2, D14, D15, D21).
2. Sprint commands: create, edit, reorder, delete, start and complete (D3 to D7).
3. The plan-items command and backlog ranking (D10).
4. The backlog screen with sections, totals, filters, paging, inline create and the row menu (D8, D9, D11 to D13).
5. Estimates on the item screen, create form, cards and rows, and the project's unit (D14, D15).
6. The Scrum board narrowed to the active sprint, with its header and completion (D16).
7. The Kanban backlog (D17).
8. Live updates and audit (D18, D20), and one-card refresh on boards and backlogs (D23).

## Out of scope

Sprint notices (Phase 13); burndown, velocity and sprint reports (Phase 16); the epics panel and epics as parents (Phase 9); time tracking (Phase 12); parallel sprints and capacity planning (area 5, Later); filters beyond the quick filters (Phase 14).

## Tests

- **Unit:** sprint rules (names, goals, dates, states, which moves are allowed); which items completion moves; totals with subtasks, epics and missing estimates; estimate parsing; the subtask's sprint coming from its parent.
- **Integration:**
  - sprints: create, edit, reorder, delete with items going to the backlog; start (one active, stale version, idempotent retry); complete to the backlog, a planned sprint and a new sprint; Done items staying; history rows; audit rows without names;
  - plan-items: between sections, ranking, several items, the 300 cap, refusals with nothing changed, subtasks and epics refused, idempotent retries, completed sprints refused;
  - hidden items: absent from rows, counts and totals; moved by completion and deletion with history (C2); hidden neighbours refused as on the board;
  - estimates: save, conflict, history, unit change audited;
  - the Scrum board shows only the active sprint and its subtasks; the Kanban backlog takes the first column off the board;
  - live hub: sprint events refresh the project's streams with no IDs; item moves reach only readers who can view them;
  - one-card reads (D23): the same card as the full read for visible items, and the same "not shown" for hidden, missing and filtered-out items;
  - upgrade over Phase 7 data.
- **Permission matrix:** the backlog read, every sprint command, plan-items, the estimate and sprint fields and the estimate unit, for every existing actor, with hidden and missing items compared exactly.
- **Browser:** a lead creates a sprint, drags stories into it and ranks them, and a second browser sees it; a member without Manage sprints can't start one; the lead starts the sprint and the board shows only its items; completing sends an unfinished item to the next sprint; the row menu at phone width; Kanban backlog on and off; restricting an item removes it from another person's open backlog and its total; axe on the backlog and dialogs in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 7 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No sprint names, goals or item text in audit, outbox, job results or logs
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] No new packages
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 8? |
|---|---|
| Live board updates near the 2-second limit under `next dev` (Phase 7 remaining issue) | Yes, D23, as you decided |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |
| Integration tests leave the `auralith_projects_*_test` databases | No |
| `CLAUDE.md`'s Commands section still says "planned" | No; I can update it in this phase if you like |

## Required Phase Completion Report

`docs/Phase-8-Completion-Report.md`, with the same sections as before.
