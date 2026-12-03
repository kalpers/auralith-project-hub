# Phase 7 Completion Report

**Status: accepted by the owner, 2026-12-03. Committed as `06ac0b5`, with the CI fix `70992bd`; CI passed.**

## Summary

Scrum and Kanban projects now have a board. Cards move between columns through the Phase 6 transition command, so the workflow's rules and reasons apply on the board exactly as on the item screen.

- Each Scrum and Kanban project has one board, made when the project is created or, for existing projects, by the migration. It starts with one column per status, in workflow order. Basic projects have no board and no Board link.
- Dragging a card into another column moves the item to that column's status. If the column holds several statuses the item may enter, the person picks one. A move the workflow refuses puts the card back and shows the same reason the item screen gives. A move into Done gets the default resolution.
- Cards are ordered by a new rank, which Phase 8's backlog will share. People with "Edit items" can reorder cards within a column. A background job shortens rank keys if they grow long.
- On phones the board shows one column at a time. Every card has a menu that moves it to another status or up and down its column. This is the path for keyboards, screen readers and touch screens.
- Swimlanes (None, Assignee, Priority) and quick filters (Only mine, Recently updated) are kept in the address. Kanban boards mark columns over their limit in text and hide Done items after a set number of days (14 by default).
- Project administrators edit the board on a new "Board" settings tab. They can add, rename, reorder and remove columns, put several statuses in one column or leave a status off the board, and set limits and the Done cutoff. Saves are versioned and audited with counts only.
- Open boards update live when items move or change, when the board's settings are saved, and when the workflow is published.

C1 to C4 and D1 to D22 were built as approved on 2026-12-03. Details and differences decided while building are under Architectural decisions.

Nothing was ported. The Knowledge Hub has no boards or ranks. The rebalance is the second job kind on this repository's Phase 1 job runner.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. One new package: `@dnd-kit/core` 6.3.1 (MIT). It brings `@dnd-kit/accessibility` and `@dnd-kit/utilities` (MIT) and `tslib` (0BSD), all compatible with AGPL-3.0.

## Policies

- **Still two status writers (Phase 6 C1).** The body of `transitionItem` is now `applyTransition` in the same file, which runs inside a caller's transaction. `transitionItem` and the new `moveCard` both call it. The Phase 6 search test still finds only `transition-item.ts` and the status move job writing `status_id`. Both writers now also set `status_changed_at`; the job sets it only when the status actually changes.
- **Moving a card (D10 to D12)**, `src/workflows/move-card.ts`, runs in one transaction with one idempotency key:
  1. It takes the project's rank lock (shared), then locks and authorizes the item: `items.transition` for a move between statuses, `items.edit` for a reorder only. Hidden and missing items give the same `not_found`.
  2. It runs `applyTransition` with no resolution, so Done gets Done.
  3. It sets the rank only if the person has `items.edit`.

  A refusal rolls everything back, rank included. Two drops into the same gap at once: one gets the "board changed" refusal, and the board reloads.
- **A card's neighbour must be visible.** A drop names the card it goes before or after. If the reader can't see that card, or it is the card itself, the drop is refused as "board changed". Between two visible cards, the new key is chosen against all items, hidden ones included, so a drop never takes a hidden item's key and reveals nothing about them.
- **Rank (D15, D16).**
  - Keys are base-62 text compared with `collate "C"`, unique per project, and never end in "0" (`src/modules/boards/rank.ts`, 7 unit tests including random-move property tests).
  - Item creation and card moves take a shared PostgreSQL advisory lock per project. The rebalance batch takes it exclusively. The lock is always taken before any row lock.
  - New items go to the bottom. Creation retries a key collision up to five times.
  - A move whose key would be longer than 64 characters still saves and queues `boards.rebalance-ranks`, one per project at a time. The job rewrites keys 500 items per batch, from the bottom up, into evenly spaced short keys after a new prefix. The order holds while cards move and are created between batches.
- **What a board shows (D8, D17, D18).**
  - Cards are the reader's visible items in mapped statuses, except epics.
  - Kanban boards leave out Done items whose status changed more than the cutoff ago.
  - Column counts are taken after visibility and the cutoff and before quick filters. With filters on, each column also says how many match.
  - Each column loads its first 100 cards by rank. "Show more cards" adds 100 at a time, up to 1,000.
- **Board settings (D5 to D7)** need `project.administer`. A save:
  - locks the workflow, then the board, in the order a workflow publish takes them;
  - checks the version and validates against D7 and the live statuses;
  - rewrites columns and mappings;
  - audits `boards.updated` with counts only (columns added, removed and kept, statuses off the board);
  - announces the `board` project event.
- **Workflow publish (D4)** updates the board in the same transaction. A new status gets its own column after the last column of its category. A removed status leaves its column. A full board (20 columns) gets no new column, and the status stays off the board.
- **Live updates (D20).** Moves send the usual item events, which are rechecked per reader. Settings saves send the new content-free project event `board`. Events carry IDs only and are sent after commit. An open board refreshes on any of them.
- **Audit, outbox, jobs and logs** hold IDs and counts only.

## Architectural decisions

As approved in `docs/Phase-7-Boards-Implementation-Plan.md`. Details decided while building, including the differences from the plan's wording:

- **Only `@dnd-kit/core`, not `@dnd-kit/sortable` (D14, D22).** The board places cards itself: a drop goes before or after the card under the pointer, or at the bottom of a column. The sortable preset added nothing the rank code needed. One package fewer.
- **A drop without "Edit items" keeps the card's place (D12 said "at the bottom").** Moving a card to the bottom changes its rank, and rank changes are what D12 reserves for people with "Edit items". Keeping its rank changes nothing they aren't allowed to change. The card then shows wherever its existing rank puts it in the new column.
- **Live updates refresh the whole board (D20 said item events refetch the card).** The board rereads through its normal, access-checked query, as lists do, so there is one read path to keep right. It is slower than refetching one card; see Remaining issues.
- **Item creation uses an advisory lock and retries, not the project row lock (D15).** Rank needs the same lock for moves, which don't touch the project row. The advisory lock covers both.
- **The Board link and tab depend on the template.** Every project page passes `board: template !== "basic"` to the sidebar. This matches D2, because a board exists exactly when the template is Scrum or Kanban.
- **Shared refusal text.** `refusalMessage` moved from `src/app/items/actions.ts` to `src/http/transition-messages.ts`, so the item screen and the board say the same thing.
- **A failed drag still reaches the server.** If no status in the column has an allowed transition, the board sends the move anyway so the person sees the server's reason, as D10 wants, rather than a guess made in the browser.
- **The settings editor keeps the server's version.** After a save it starts again from the saved board, with real IDs for new columns. If someone else saves first, the edits are kept and marked, and saving them is refused, as in the Phase 6 workflow editor.
- **Fixes found by the browser tests:**
  - With swimlanes on and nothing matching the filters, the board showed no columns. It now shows the empty columns.
  - Screen-reader-only text inside off-screen columns stretched the page sideways at narrow widths. The column area is now positioned, so it scrolls in its own box.
  - dnd-kit's generated IDs differed between the server and the browser and caused a hydration warning. The board now passes a stable ID.
  - Found by CI on `06ac0b5`: after picking a status in the "which status?" question, the question stayed open. It now closes.

## Migrations

| Migration | Contents |
|---|---|
| `0011_boards` | Tables `boards`, `board_columns`, `board_column_statuses`. Checks on kind, Done days (Kanban only, 1 to 365), positions, limits (1 to 999) and case-folded unique column names. `work_items.rank` (nullable for the backfill) with the unique `(project_id, rank collate "C")` index, and `status_changed_at`. Generated. |
| `0012_board_seeds_and_backfill` | A board per Scrum and Kanban project (Kanban with 14 days), a column per live status in order, and the mappings. Evenly spaced five-digit ranks by item number. `status_changed_at` from the latest `status` or `status-moved` history row, otherwise `created_at`. Custom (`drizzle-kit generate --custom`). |
| `0013_work_item_rank_required` | `rank` NOT NULL. Generated after the backfill. |

All three were reviewed and applied with `npm run db:migrate` to the development database, which had no projects, so the backfill had nothing to do there. The backfill over Phase 6 data is tested by `phase-7-upgrade.test.ts` in its own database. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; `/projects/[key]/board` and `/projects/[key]/settings/board` are listed |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's findings |
| `npm run test:unit` | 436 passed (24 files) |
| `npm run test:integration`, as the runtime role | 1,632 passed (22 files) |
| `npm run test:e2e` with `CI=1` against the production build | 46 passed, no retries |
| `npm run test:e2e` against `next dev` | Last full run: 46 passed. Earlier full runs (4) after the last code changes: one failed `accounts.spec.ts` because its page list lacked the board screens (fixed). Three failed "a card dropped into Done" on the 2-second live limit: the second browser showed the move late. A timing probe in one run measured 2,046 ms with the stream open, so the update is slow, not lost. One run instead failed two Phase 3 and 5 tests on time limits (two-step setup, description paste); both passed in every other run. `boards.spec.ts` alone passed in 5 of 6 runs; the other failed during sign-in (next row) |
| `next dev` cache | The stale `.next/dev` sign-in reload loop came back three times after source edits. Deleting `.next/dev` fixed it each time, as in Phases 5 and 6 |
| `db:generate` | No changes; migrations reviewed |
| Permission matrix | `item-matrix.test.ts` (727 tests) adds the board read, move-card, board settings read and save, and move-card on a restricted item and by ID. Move-card joins the exact comparison of hidden and missing items. Each kind of actor's board must match their single-item checks. The test still fails if an operation is exported without an entry |
| Rules broken on purpose | Removing the visibility filter from the board's card query failed 8 tests: 6 matrix "board agrees with single checks" tests and 2 board tests. I restored the file from a copy and compared the two |
| Names in audit, outbox, jobs and logs | After a full browser run, none of the 81 audit rows (2 board and 4 workflow events), the outbox rows or the job row held an item, status, column or project name the tests typed. Board audits hold counts only. The new code writes no logs |
| Theme tokens | No new tokens. The over-limit column uses `warning` and `warning-soft` and says "Over limit" in text. The raw-color test passes |
| Atlassian names, icons, colors or copy | None in the changed and new files outside `docs/`. The sidebar icon is Lucide's `Columns3` |
| Package licenses | `@dnd-kit/core`, `@dnd-kit/accessibility`, `@dnd-kit/utilities`: MIT. `tslib`: 0BSD |
| Secrets | None in the changed and new files |
| CI | Failed on `06ac0b5`: "an administrator puts two statuses in one column" lost its click on the status question. dnd-kit ignores every click for 50 ms after a drop (so a drop doesn't also click what is under the pointer), and against the production build the test clicked inside that window. I reproduced it locally (2 of 4 production runs). The test now tries the click again until the question closes, and the question now closes when a status is picked. After the fix: 6 of 6 production runs of `boards.spec.ts` and a full production run (46) passed, along with lint, typecheck and build. CI passed on `70992bd` |

## Tests executed

- **Unit:**
  - `rank.test.ts` (7): keys between, before and after; shared digits and adjacent keys; refusals; order over random moves; growth from repeated drops into one gap; even spacing after a prefix; the fixed-width keys the migration writes.
  - `board-rules.test.ts` (11): valid boards and every D7 rule; limits and the cutoff on Kanban only; name trimming; starter columns; placing a new status's column; free names; which statuses a drop may pick; the Done cutoff; over the limit, not at it; reading lanes, filters and card counts from the address.
- **Integration:**
  - Boards (`boards.test.ts`, 19 tests):
    - starter boards for each template;
    - cards in rank order, new items at the bottom, subtasks with their parent, no epics;
    - drops with history, the status time and one event; Done's default resolution; every refusal with nothing changed, rank included; idempotent retries; viewers, hidden and missing items refused;
    - neighbours that are hidden or the card itself refused; placing between visible cards without taking a hidden item's key; drops without "Edit items"; two drops into one gap at once;
    - hidden items left out of cards and counts; Only mine and Recently updated; the Done cutoff on Kanban only; paging with match counts;
    - settings: merging statuses, leaving one off, limits, the cutoff, audit counts, stale saves, swapping two column names, invalid settings refused;
    - workflow publish adding and removing columns;
    - queuing one rebalance; rebalancing across batches and a stop while cards move and are created;
    - other edits not touching the status time.
  - Live hub (2 more tests): a card move reaches only readers who can view the item; a settings save refreshes the project's streams with no IDs.
  - Upgrade (`phase-7-upgrade.test.ts`): Phase 6 migrations and data, then Phase 7. It checks boards per template, columns and mappings, ranks by item number, and `status_changed_at` from history.
  - The table list includes the board tables. The Phase 6 status-writer search still passes. The permission matrix, and every earlier test.
- **Browser (`boards.spec.ts`, 11 tests):**
  - A Kanban board has a column per status, and new items are in Backlog. Members get no Board settings.
  - A mouse drag moves a card. A second browser sees it within 2 seconds, and the item's history records it.
  - An administrator requires a due date to enter In review. A drag there returns with "Fill in due date first."
  - A drop into Done shows Done as the resolution on the item screen.
  - An administrator sets a limit of 1 on In progress, which holds 2 cards. An open board marks it "Over limit" with "2 of 1".
  - Swimlanes by assignee and Only mine change the board and the address. Empty filters still show columns.
  - An administrator puts Selected into Backlog and removes the Selected column. An open board updates, and a drop into Backlog asks which status.
  - At 320 px: one column at a time, no drag handles, no sideways page scroll. The card menu moves a card, and axe passes.
  - Restricting an item removes its card from another member's open board, and the column count drops.
  - axe passes on the board, the open card menu and the settings, in both modes.
- **Accessibility:** `look-and-feel.spec.ts` now includes the board and board settings in its every-screen axe check in both modes and its 320 px list. `accounts.spec.ts` lists both screens as needing sign-in.

## Screenshots

The look-and-feel test now saves the board and board settings in both modes and at phone width. They aren't committed. To make them again:

```text
$env:SCREENSHOT_DIR = "<folder>"; npm run test:e2e
```

## Not tested

- Keyboard dragging (dnd-kit's keyboard sensor) in a browser test. The card menu, which is the keyboard path D13 relies on, is tested.
- Touch dragging on a real tablet. Phones get the menu instead of dragging.
- Boards with thousands of cards, and rebalancing more than a few batches. Speed is measured in Phase 21.
- More than one web process, screen readers by hand, Windows high-contrast mode, and browsers other than Chromium, as in earlier phases.

## Files changed

New:
- Docs: `docs/Phase-7-Boards-Implementation-Plan.md`, this report.
- Migrations: `drizzle/migrations/0011_boards.sql`, `0012_board_seeds_and_backfill.sql` and `0013_work_item_rank_required.sql`, with their snapshots.
- Schema: `src/db/schema/boards.ts`.
- Modules:
  - `src/modules/boards/` (`rank` and its test, `board-rules` and its test, `item-ranks`, `boards`);
  - `src/workflows/move-card.ts`.
- Screens and actions:
  - `src/app/projects/[key]/board/page.tsx`;
  - `src/app/projects/[key]/settings/board/page.tsx`;
  - `src/app/projects/board-actions.ts`;
  - `src/http/transition-messages.ts`.
- Components: `board-view`, `board-settings-editor`.
- Tests:
  - integration: `tests/integration/boards/boards.test.ts`, `tests/integration/database/phase-7-upgrade.test.ts`;
  - browser: `tests/e2e/boards.spec.ts`.

Changed:
- `package.json` and the lock file (`@dnd-kit/core`).
- Schema: `work-items.ts` (rank, status time), `index.ts`, the migration journal.
- Modules:
  - `src/workflows/transition-item.ts`: `applyTransition` extracted, status time;
  - `workflows/status-move-job.ts`: status time;
  - `workflows/workflows.ts`: the board update on publish;
  - `work-items/work-items.ts`: rank on create;
  - `projects/projects.ts`: the starter board on create;
  - `live-updates/live-events.ts`: the `board` project event;
  - `auditing/audit-event-definitions.ts`: `boards.updated`;
  - `infrastructure/jobs/job-kinds.ts`: the rebalance job.
- HTTP and actions: `page-data.ts`, `src/app/items/actions.ts` (shared refusal text).
- Screens: every project page passes whether the project has a board.
- Components: `signed-in-page` (full width, board flag), `project-sidebar` (Board link), `settings-tabs` (Board tab).
- Tests:
  - helpers: `projects.ts`, `look-accounts.ts`, `item-accounts.ts` (boards, and an optional Kanban template);
  - integration: `migrations-and-seed.test.ts`, `live-hub.test.ts`, `item-matrix.test.ts`, `workflows.test.ts`;
  - browser: `look-and-feel.spec.ts`, `accounts.spec.ts`.

## Risks

- No new accepted risks. ADMIN-001, ITEMS-001 and DEV-001 are unchanged, and Phase 7 is none of their review triggers.
- **Counts differ between people.** Each person's column counts and limits count only the cards they can see (D18). Two people may see a column as over and under its limit at the same time.
- **Off-board item counts for administrators** count only items the administrator can view, unlike Phase 6's per-status counts.

## Remaining issues

- **Live board updates are near the 2-second limit under `next dev`.** In three of five full `next dev` browser runs, one board update arrived just after 2 seconds (measured once at 2,046 ms, with the stream open). It never happened in the production run or when `boards.spec.ts` ran alone. `next dev` printed "The destination stream errored while writing data" in the same runs, as in Phases 5 and 6. A refresh rereads the whole board; refetching only the changed card, as D20 described, would be faster. I'd like your view on whether to do that now or measure it in Phase 21.
- From earlier phases:
  - the owner role is a PostgreSQL superuser, and `db:migrate` and `admin:create` use development dependencies (Phase 22);
  - integration tests leave `auralith_projects_seed_test`, `auralith_projects_upgrade_test`, `auralith_projects_upgrade6_test` and now `auralith_projects_upgrade7_test`;
  - the repository stays private until the application is complete;
  - `CLAUDE.md`'s Commands section still says the commands are "planned".

## Next-phase readiness

Phase 8 (backlog and sprints) can be planned after your review. These pieces are ready for it:
- The backlog can order items by `work_items.rank` and reorder them with `placeItem` (`src/modules/boards/item-ranks.ts`), so the board and the backlog stay in step (C4).
- A Scrum board's card query (`getBoard`) is the one place to narrow to the active sprint (C1). `boards.kind` already tells Scrum from Kanban.
- Estimates can join the card fields in `BoardCard` (D9).
