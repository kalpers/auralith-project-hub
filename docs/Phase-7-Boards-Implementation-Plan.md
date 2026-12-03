# Phase 7: Boards Implementation Plan

**Status: approved by the owner as recommended, 2026-12-03 (C1 to C4 and D1 to D22).**

## Purpose

Add boards (area 4): one board per Scrum or Kanban project (4.1, 1.3), columns mapped to statuses where a drag is a transition (4.2), column limits (4.3), swimlanes (4.4), quick filters (4.5), live updates (4.6), hiding old Done items on Kanban (4.7), and a status menu on cards for phones and keyboards (4.8).

A drag calls the Phase 6 transition command, so the workflow's rules and reasons apply unchanged. This phase also adds the fractional rank (`README.md` 4, `Project-Decisions.md` "Ordering"), because cards in a column need an order. Phase 8's backlog will use the same rank.

This phase isn't marked "port". The Knowledge Hub has no boards, so nothing is copied.

## Starting state, checked 2026-12-03

- `main` at `292141b`, clean. Phase 6 accepted, CI passed.
- Migrations `0000` to `0010`. `projects.template` is `scrum`, `kanban` or `basic`. Each project has one workflow (`workflows`, `workflow_statuses` with `position` and `category`, `workflow_transitions`).
- `work_items` has no rank and no record of when its status last changed. `parent_id` exists. Standard items (Epic, Story, Task, Bug) can't have a parent yet (`item-rules.ts`: only subtasks have one). Epic as a parent of stories is Phase 9 (6.1).
- `transitionItem` (`src/workflows/transition-item.ts`) opens its own transaction and takes an idempotency key. It refuses with `TransitionRefusedError` (`stale`, `no-transition`, `permission`, `fields`). With no resolution, a move into Done gets Done (Phase 6 D10).
- Item creation increments `projects.item_counter`, which locks the project row, so two creates in one project run one after the other.
- Live updates: the `project` topic exists and already receives item events (rechecked per reader) and the content-free `workflow` refresh. Item events are `created`, `updated` and `restricted`.
- Saved filters don't exist (Phase 14). Sprints don't exist (Phase 8).
- No drag-and-drop package is installed.
- `docs/accepted-risks.md`: ADMIN-001, ITEMS-001, DEV-001. None has a Phase 7 review trigger.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 4.1 gives Scrum projects a Scrum board, which shows the active sprint. Sprints are Phase 8, and `CLAUDE.md` says to build nothing from later phases. | **In Phase 7 a Scrum board shows the same items a Kanban board does (every item in a mapped status), with a line saying sprints arrive later. It has no column limits (4.3 is Kanban only) and doesn't hide Done items (4.7 is Kanban only). Phase 8 narrows it to the active sprint.** The `boards.kind` column is stored now from the template. | Scrum teams get a working board now, and Phase 8 changes one query rather than the screen. Storing the kind isn't building sprints. |
| C2 | 4.4 lists swimlanes by epic, but standard items can't have an epic parent until Phase 9 (6.1). | **Offer None, Assignee and Priority in Phase 7. Phase 9 adds Epic when items can belong to epics.** | An epic lane would always be empty now. Building epic parents early would pull Phase 9 forward. |
| C3 | 4.5's quick filters include "saved filters chosen by the project admin". Saved filters are Phase 14. | **Only mine and Recently updated in Phase 7. Phase 14 adds the admin's saved filters to the same bar.** I'll note it in the Phase 14 plan. | No saved filters exist yet to choose from. |
| C4 | `README.md` 4 and `Project-Decisions.md` put rank ("backlog and board order") in fractional keys, but the roadmap lists rank under neither Phase 7 nor 8. | **Add rank in Phase 7: one rank per item, shared by the board and Phase 8's backlog.** | Columns need an order now, and one rank keeps the board and backlog in step (moving a card up on the board moves it up in the backlog), as teams expect. |

## Decisions for the owner

### Boards and columns

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How are boards stored? | **`boards` (one per project, unique; `kind` `scrum` or `kanban`; `hide_done_after_days`; `version` for concurrency), `board_columns` (board, name, position, limit) and `board_column_statuses` (column, status; each status in at most one column of the board).** | 4.1 and 4.2. Separate rows let a column hold several statuses and keep a status on one column. |
| D2 | Which projects get a board? | **Scrum and Kanban projects, from `createProject` and, for existing ones, the migration (D19). Basic projects get none (1.3, "list only"), and the Board link isn't shown for them.** | 1.3. Changing the template later doesn't change a project. |
| D3 | What are the starting columns? | **One column per live status, in workflow order, named after the status.** Software gives Backlog, Selected, In progress, In review, Done. | Every item shows somewhere from the start. Teams merge columns if they want fewer. |
| D4 | What happens when the workflow changes? | **Publishing a workflow updates the board in the same transaction: a new status gets its own new column, placed after the last column holding a status of the same category; a removed status leaves its column (an empty column stays until an admin removes it); a renamed status keeps its column and the column's name.** | Nothing disappears from a board without the admin seeing why. Phase 6 publish already locks the workflow, so the board change is part of the same version. |
| D5 | Can a status be left off the board? | **Yes. Admins can move a status to "Not on the board". Its items stay in the list and item screens but not on the board, and the settings screen says how many statuses and items (those the admin can view) are off it.** | Teams hide statuses such as "Backlog" on Kanban boards. Showing the count stops items getting lost. |
| D6 | Who edits the board? | **`project.administer`: add, rename, reorder and remove columns; move statuses between columns or off the board; set Kanban limits; set the Done cutoff. Saved with the board's `version`, so two admins can't overwrite each other. Audited as `boards.updated` with counts only. Anyone with `project.browse` opens the board.** | 4.2, 4.3 and Phase 4's permissions. Board settings are administration; using the board is browsing. |
| D7 | Column rules? | **1 to 20 columns; names 1 to 40 characters, unique on the board without regard to case; a limit is a whole number from 1 to 999 or none; a column may be empty of statuses.** | Keeps the screen usable at 320 px with sideways scroll and stops typos. |

### Cards and moving them

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D8 | Which items are cards? | **Stories, tasks, bugs, subtasks and any added standard type. Epics aren't cards. Subtasks show their parent's key.** Every card passes `itemAccess`, so restricted items the reader can't view never appear (`README.md` 6). | Epics are containers and become lanes in Phase 9. Showing subtasks lets people move their own work. |
| D9 | What does a card show? | **Type icon, key, summary (two lines), priority, assignee avatar, due date if set (marked when past), and the parent key for a subtask.** No settings for this (card layouts are Later). | The fields people scan on a board. Labels and estimates add clutter; estimates come with Phase 8. |
| D10 | What does a drop between columns do (4.2)? | **A new command, `src/workflows/move-card.ts`, in one transaction with one idempotency key: it runs the transition command's steps to the target status (shared code, not a copy), then sets the rank at the drop position. A refusal rolls both back, the card returns, and the board shows the reason the item screen would (`no-transition`, `permission`, `fields`, `stale`). With no resolution chosen, Done gets Done (Phase 6 D10).** `transitionItem` is refactored so its body can run inside a caller's transaction; it stays the only status writer besides the status move job, and the Phase 6 search test still guards that. | 4.2 and the "one transition command" rule. One transaction means a refused move never leaves a half-moved card. |
| D11 | Which status does a drop pick when a column holds several? | **The first status in the column, in workflow order, that the item has a transition into. If several work, the person picks from a small menu. If none, the drop is refused with `no-transition`.** | Predictable, and the menu only appears when there is a real choice. |
| D12 | Reordering within a column? | **Allowed, with `items.edit` on the item. A drop in another column by someone without `items.edit` still makes the transition and puts the card at the bottom.** Rank changes write no history (rank isn't one of 2.3's fields) but send the item `updated` event. | Ranking changes the shared order other people see, so it needs edit rights; history full of "ranked higher" rows hides real changes. |
| D13 | Phones and keyboards (4.8)? | **Every card has a menu button with "Move to" (the moves the person may make, using Phase 6's list with reasons) and "Move up / Move down / To top / To bottom" for rank. On screens narrower than 640 px the board shows one column at a time with a column picker and no dragging.** | 4.8. The same menu is the keyboard and screen-reader path on every screen size, so drag is never the only way. |
| D14 | Drag-and-drop package? | **`@dnd-kit/core` 6.3.1 and `@dnd-kit/sortable` 10.0.0 (MIT).** They support pointer and touch, auto-scroll, and keyboard dragging with screen-reader announcements we write ourselves. The alternative is the browser's own drag events with no package: smaller, but no touch support, no keyboard dragging and more code of our own. I'm not recommending `@dnd-kit/react`, which is still 0.x, or any Atlassian drag library. | Mature, MIT, widely used, and its announcements can carry our own text. The D13 menu remains the main path for keyboards. |

### Rank

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D15 | How does rank work (C4)? | **`work_items.rank`, a text key in our own fractional-index scheme (digits and letters, compared with the `C` collation), unique per project and NOT NULL. A move writes one key between its two neighbours. New items go to the bottom; creation already locks the project row, so two creates can't pick the same key. Two moves into the same gap at once: the second hits the unique index and is refused with "the board changed", and the board reloads.** Our own code, about 100 lines with unit tests (`README.md` 10 asks for rank key unit tests). | One row per move, as `README.md` 4 requires. A small, tested function beats a dependency for this. |
| D16 | What if keys grow long? | **When a new key would be longer than 64 characters, the move still saves, and a job `boards.rebalance-ranks` gives the project's items evenly spaced short keys, 500 items a batch, in current order. One rebalance per project at a time.** | Repeated drops into one spot make keys longer. A batched job follows `README.md` 7.7, and rebalancing should be rare. |

### Viewing the board

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D17 | Swimlanes, quick filters and Done cutoff? | **Swimlanes (None, Assignee, Priority; C2) and quick filters (Only mine = assigned to me; Recently updated = changed in the last 24 hours; C3) are each person's choice, kept in the address so links share them. Kanban boards hide items in Done statuses whose status changed more than `hide_done_after_days` ago (default 14, admin can set 1 to 365 or "show all"; 4.7). This needs a new `work_items.status_changed_at`, written by the transition command and the status move job.** | 4.4, 4.5 and 4.7. "Older than 14 days" must mean time in Done, not time since any edit. |
| D18 | Counts, limits and big boards? | **Column counts and limits count only cards the reader can view, after the Done cutoff and before quick filters. A Kanban column over its limit is marked, with text, not only color (4.3). Each column loads its first 100 cards by rank with "Show more".** | `CLAUDE.md`: every count filters by what the reader can view, so two people may see different counts. Paging keeps a 100,000-item project usable. |

### Live updates, screens, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D19 | Existing projects and items? | **A generated migration adds the tables and nullable `rank` and `status_changed_at`. A custom migration creates each Scrum and Kanban project's board (D3), gives each project's items evenly spaced ranks by item number, and sets `status_changed_at` from the latest `status` or `status-moved` history row, otherwise `created_at`. A last generated migration makes both columns NOT NULL.** | One upgrade path, tested over Phase 6 data, as Phase 6 did. |
| D20 | Live updates (4.6)? | **The board listens on the existing project topic. Item events refetch that card through the board's normal, access-checked query; a `restricted` event the reader can't see refreshes the board with no ID (as lists do now). Board settings changes and workflow publishes send content-free project events (`board` is added next to `workflow`). Events are sent after commit and rechecked per reader, and removal from an SBU closes the stream (12.8).** | `README.md` 3 and 4.6. The project topic already gives the rechecks; only one new event name is needed. |
| D21 | Screens? | **Board at `/projects/KEY/board`, under "Board" in the project sidebar (Scrum and Kanban only): columns with counts and limits, lane and filter controls, cards, and the card menu (D13). Board settings as a Settings tab for administrators: columns, statuses per column (including "Not on the board"), limits and the Done cutoff. Built from Phase 3 components and tokens, axe-checked in both modes and at 320 px.** | 4.1 to 4.8 with the existing look and feel. |
| D22 | New packages? | **`@dnd-kit/core` and `@dnd-kit/sortable` (D14). Nothing else.** | MIT, compatible with AGPL-3.0. |

## What is ported from the Knowledge Hub

Nothing. It has no boards or ranking. The batched job runner used by D16 was ported in Phase 1 and lives in this repository.

## Tables

| Table | Purpose |
|---|---|
| `boards` | Project (unique), kind, hide-done days, version |
| `board_columns` | Board, name, position, limit |
| `board_column_statuses` | Column, status, with the board copied in so a status is unique per board |

Also: `work_items.rank` (unique per project, `C` collation) and `status_changed_at`; checks on names, positions, limits and days. Rules across rows (D7, statuses belonging to the board's workflow) are checked in commands and tested.

## Rules

- `status_id` is still written only by the transition command (including when `move-card` calls it) and the status move job.
- Every card, count and lane comes through `itemAccess`; the board's columns are readable with `project.browse`.
- Live events carry IDs only, are delivered after commit and are rechecked per reader.
- Audit, outbox, job results and logs hold IDs and counts only, never column, status or item names.

## In scope

1. The tables, migrations and backfill (D1, D19), and boards for new projects (D2, D3).
2. Board updates on workflow publish (D4).
3. Rank keys, the rank on new items, and the rebalance job (D15, D16).
4. The move-card command and the transition refactor (D10 to D12).
5. Board settings with audit (D5 to D7).
6. The board screen, cards, menu, swimlanes, quick filters, limits, Done cutoff and paging (D8, D9, D13, D17, D18, D21).
7. Live updates (D20).

## Out of scope

Sprints, the backlog and the Scrum board's sprint scope (Phase 8); epic swimlanes and epics as parents (Phase 9); estimates on cards (Phase 8); custom fields on cards (Phase 10); saved filters as quick filters (Phase 14); boards across projects and card layout settings (area 4, Later); more than one board per project.

## Tests

- **Unit:** rank keys (between, before, after, ordering, length, rebalance spacing, property tests over random moves); choosing the status for a drop (D11); board validation (D7); placing a new status's column (D4); the Done cutoff.
- **Integration:**
  - move-card: allowed drops, every refusal code with nothing changed, Done gets the default resolution, ranking with and without `items.edit`, idempotent retries, two drops into one gap, restricted and missing items not found;
  - board settings: version conflicts, invalid boards refused, statuses from another workflow refused, audit rows without names;
  - workflow publish adds and removes columns;
  - board reads: hidden items absent from cards, counts and lanes; the Done cutoff; paging;
  - rank on create, and the rebalance job across batches and a lapsed lease;
  - the Phase 6 search for `status_id` writers still finds only two;
  - live hub: a move reaches only readers who can view the item; board events refresh the right streams;
  - upgrade over Phase 6 data: boards per template, ranks by number, `status_changed_at` from history.
- **Permission matrix:** the board read, move-card, rank, board settings read and save, for every existing actor, with hidden and missing items compared exactly.
- **Browser:** two browsers on one Kanban board see each other's drags within two seconds; a drag the workflow forbids returns with the reason; a drop into Done shows the resolution; a column over its limit is marked; swimlanes and quick filters; an admin merges two statuses into one column and the open board updates; the card menu moves a card at phone width; restricting an item removes it from another person's open board; axe on the board and settings in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; migrations reviewed and applied over Phase 6 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No column, status, item or project names in audit, outbox, job results or logs
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] New package licenses checked (MIT)
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 7? |
|---|---|
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |
| Integration tests leave `auralith_projects_seed_test`, `auralith_projects_upgrade_test` and `auralith_projects_upgrade6_test` | No |
| `CLAUDE.md`'s Commands section still says "planned" | No; I can update it in this phase if you like |
| A slow live update and the `next dev` "destination stream errored" message (Phase 6) | Watched closely, since 4.6 depends on live updates |
| A status move whose items all fail stays as last shown until reload (Phase 6) | No |

## Required Phase Completion Report

`docs/Phase-7-Completion-Report.md`, with the same sections as before.
