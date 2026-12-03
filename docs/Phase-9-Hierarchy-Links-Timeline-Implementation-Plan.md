# Phase 9: Hierarchy, Links and Timeline Implementation Plan

**Status: approved by the owner as recommended, 2026-12-03 (C1 to C4 and D1 to D24).**

## Purpose

Add links between items (2.6) and the hierarchy and timeline (area 6): three levels, Epic, then Story, Task or Bug, then Subtask (6.1); epic progress by count and by estimate (6.2); a timeline of epics with start and due dates, their children when expanded, and dates that can be dragged (6.3); and "blocks" links drawn as dependency lines (6.4).

It also keeps two promises made by earlier plans: epic swimlanes on boards (Phase 7 C2) and an epics panel on the backlog (Phase 8 D8).

This phase isn't marked "port". The Knowledge Hub has no epics, links between items or timeline, so nothing is copied.

## Starting state, checked 2026-12-03

- `main` at `5eddee7`, which holds your status update to `docs/Phase-8-Completion-Report.md`. Phase 8 accepted, CI passed.
- Migrations `0000` to `0014`. Seed data comes in custom migrations (`0006`, `0008`, `0012`) next to generated ones.
- `item_types.level` is `standard` or `subtask` (`item-rules.ts`). Epic is a standard-level type known only by `built_in = 'epic'`. Boards, the backlog, `plan-items` and the item screen test `builtIn === "epic"` in five places.
- `work_items.parent_id` exists and is used only by subtasks (`mayHaveParent`: a standard item has no parent). Phase 5 D8 left changing parents and epic children to this phase.
- Restrictions: `excluded()` in `src/modules/permissions/item-access.ts` makes a subtask follow its parent's restriction by testing `t.level = 'subtask'`, so standard items with a parent won't inherit anything.
- Type changes stay within a level (Phase 5 D9). Today a Story can become an Epic, and Phase 8 takes it out of its sprint when it does.
- Items have a due date but no start date. 2.3's standard fields don't include one.
- Board swimlanes: None, Assignee, Priority (`SWIMLANES` in `board-rules.ts`).
- Live updates: item events `created`, `updated`, `restricted`; project events `workflow`, `board`, `sprint`. Boards and backlogs refetch one card or row per item event (Phase 8 D23).
- Project archiving (1.6) and moving items (2.8) are Phase 18. Cloning (2.7) is Phase 18. Editing global lists, link types included (16.2), is Phase 20.
- `docs/accepted-risks.md`: ADMIN-001, ITEMS-001, DEV-001. ITEMS-001's trigger "any new place an item key or number is shown" applies: links and epic fields show keys. See C3.
- Packages: `@dnd-kit/core` 6.3.1 and `lucide-react` are installed. No chart, timeline or date library.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 6.3 asks for bars "with start and due dates", but items have no start date and 2.3's standard fields list only a due date. | **Add a standard field `start date` to every item, with the rule start ≤ due when both are set.** | 6.3 can't be built without it. A start date on any item (not only epics) lets children show as bars too, which 6.3 asks for. |
| C2 | 6.1 makes Epic its own level, but today Epic is a standard type, so a Story can become an Epic (and a custom "standard" type can't be an epic). Phase 5 D9 keeps type changes within a level. Making Epic a level means Story ↔ Epic changes are refused from now on. | **Add an `epic` level. Built-in Epic types move to it in the migration. Organization admins can add epic-level types. Story ↔ Epic changes are refused, as any cross-level change is.** | One place says what an epic is, and the code tests the level instead of a built-in key. A story turned epic would bring its own epic, sprint and subtasks along, which 6.1 doesn't allow. Phase 8's "becoming an epic leaves the sprint" path goes away. |
| C3 | ITEMS-001 asks for review when keys show in a new place. Links, the epic field, the timeline and history now show other items' keys. | **Keep ITEMS-001 unchanged: every new place shows a key only for an item the reader can view. A link, epic or history row whose other item is hidden is left out entirely, never shown as "hidden item". The permission matrix checks each new read.** I'll record the review in the risk's Decision line once you approve. | Nothing new is learned about hidden items, so the risk is the same as before. |
| C4 | 12.5 says subtasks follow their parent's restriction. Epic children now also have a parent. | **An epic's restriction doesn't reach its children. Only subtasks follow their parent. A reader who can't view the epic sees the child with no epic.** | 12.5 names subtasks only. Restricting an epic to hide a whole programme of work would be a new rule, and its children are often planned by other people. |

## Decisions for the owner

### Hierarchy

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How is an item's epic stored? | **In `parent_id`, as subtasks already are. `mayHaveParent`: an epic has no parent; a standard item has no parent or an epic in its own project; a subtask has a standard parent in its project.** | One parent column gives one tree, and 2.3 lists "parent" as one field. Same project, because plans across projects come later (area 6, Later). |
| D2 | Existing epics with subtasks? | **No new subtasks under an epic. Any that exist keep working and show on the epic as before.** | 6.1 has three levels. Removing data people made would be worse than leaving it. The upgrade test checks they stay readable. |
| D3 | Who sets or changes an item's epic? | **`items.edit` on the item and `project.browse` on the new epic (the person must be able to view it). Not edit on the epic. Saved like other fields (2.9) with the shown value, and kept in history as `parent`.** | Joining an epic changes the child, not the epic. Requiring view means nobody can file work under an epic they can't see. |
| D4 | Changing a subtask's parent? | **Not in Phase 9. A subtask's parent stays fixed.** | It changes who can view the subtask through restriction inheritance. It fits better with moving items (Phase 18), which has to deal with the same thing. |
| D5 | Epic progress (6.2)? | **On the epic's screen, the timeline, the backlog panel and epic lanes: done items out of all items (by status category Done), and done estimate out of total estimate in the project's unit, with "N not estimated". Counts the epic's visible children only; subtasks aren't counted.** | 6.2. Visible children only, so two people can see different numbers, as 14.4 already allows for reports. Leaving out subtasks matches Phase 8 D11's totals. |
| D6 | Where are children shown and made? | **The epic's screen gets a "Child items" section: visible children by rank with type, key, summary, status and assignee, up to 100 with "Show more", and "Add child" (pick an existing item or create one). The create form and the item screen of a standard item get an "Epic" field. A subtask shows its parent's epic, read only.** | Covers 6.1 without a new screen. Paging keeps a large epic readable. |

### Links

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D7 | Link types? | **A `link_types` table per organization, seeded with Blocks (blocks / is blocked by), Relates (relates to), Duplicates (duplicates / is duplicated by) and Clones (clones / is cloned from), each with a `built_in` key. Editing the list is Phase 20 (16.2).** | 2.6's four types, stored as data so 16.2 can add more later without a migration. Only Blocks is drawn on the timeline (6.4), found by its key. |
| D8 | How are links stored? | **`work_item_links` (type, source item, target item, who, when). One row per link, read from both ends. A symmetric type (Relates) is stored with the smaller ID first. Unique per type and pair; an item can't link to itself. Links may cross projects within the organization.** | One row can't disagree with itself. 2.6 doesn't limit links to one project, and blocking work across teams is common. |
| D9 | Who adds or removes a link? | **`items.edit` on the item whose screen it's done from, and `project.browse` on the other item. Removing works from either end under the same rule. Adding a link that exists returns it.** | 12.2 has no separate link permission. Requiring view on the other end means nobody links to work they can't see. |
| D10 | Hidden links (2.6)? | **Every link read filters both ends through `itemAccess`. A link to a hidden item isn't listed or counted anywhere. The picker for a new link only offers items the person can view, searched by key or summary across projects they can browse, 20 at a time.** | 2.6 and `README.md` 6. The picker is a new read path and joins the matrix. |
| D11 | A cap on links? | **500 links per item, counting hidden ones, refused with "This item has too many links".** | Keeps the item screen and timeline bounded. Counting hidden ones could hint that some exist on an item the person already sees, which is the same tradeoff you approved for the sprint cap (Phase 8 C2); nothing about a hidden item is shown. |
| D12 | History of links and epics? | **History rows `link` and `parent` on each item involved, with item IDs only. The history view leaves out a row whose other item the reader can't view.** | 9.3 keeps every change. Storing IDs, not keys, means a later key change (1.7) shows correctly, and leaving rows out keeps hidden items hidden (C3). |

### Timeline

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | Where and for which projects? | **`/projects/KEY/timeline`, under "Timeline" in the project sidebar of any project that uses an epic-level type. Viewing needs `project.browse`.** | Basic projects have no epic unless they turn one on. |
| D14 | What does it show (6.3)? | **One row per visible epic, by rank. "Hide done epics" on by default. Expanding an epic shows its visible children (up to 100) as rows below it. A bar runs from start to due date. An item with one date shows a marker on that day; one with neither shows "No dates". Each row shows key, summary, status and the epic's progress. Months by default; Weeks and Quarters to choose; "Today" line. Up to 200 epics, with a note when there are more.** | 6.3. The caps keep one read bounded on a 100,000-item project. |
| D15 | Dragging dates (6.3)? | **With `items.edit`, drag a bar to move both dates, or drag either end to change one, snapping to days. A new command `setItemDates` saves start and due together with both shown values (2.9) and writes a history row per changed date. A refusal puts the bar back with the reason. Every row also has a menu with "Edit dates" (a dialog with two date fields), the path for keyboards and narrow screens, where dragging is off.** | One save for a moved bar, so the two dates never disagree. Same menu-and-drag pattern as the board and backlog (Phase 7 D10, Phase 8 D10). |
| D16 | Dependency lines (6.4)? | **A line from the end of each blocking bar to the start of the bar it blocks, when both items are on the timeline (shown and expanded) and both visible. A line where the blocked item starts before its blocker ends uses the `danger` token, with the same fact in the row's text for screen readers.** | 6.4. Marking a clash is the reason to draw dependencies at all. Text keeps it accessible. |
| D17 | How is it drawn? | **Our own React and SVG with theme tokens. Dragging with pointer events (`@dnd-kit/core` doesn't fit resizing well). No new package.** | No free timeline library fits our look, tokens and accessibility without more code than it saves. |

### Boards, backlog and fields

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D18 | Epic swimlanes (4.4, Phase 7 C2)? | **Add "Epic" to the board's swimlanes: one lane per visible epic by rank, with its progress, then "No epic". A subtask goes in its parent's lane. An item whose epic is hidden goes in "No epic".** | Keeps Phase 7's promise. Hidden epics never get a lane. |
| D19 | The backlog's epics panel (Phase 8 D8)? | **A panel beside the backlog lists visible epics that aren't Done, with progress. Choosing one filters the backlog to its children (`?epic=KEY-N` in the address), with "No epic" too. Rows and cards show their epic's key and summary when the reader can view it.** | Keeps Phase 8's promise, and is how teams plan by epic. |
| D20 | Start date as a field (C1)? | **`work_items.start_date`, edited on the item screen and in the create form with `items.edit`, saved like other fields, in history as `startDate`. A start after the due date is refused with both dates in the message.** | Same handling as the due date. |

### Live updates, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D21 | Live updates? | **Adding or removing a link, or changing an epic, sends item `updated` events for every item involved (child, old and new epic; both link ends), rechecked per reader as now. The timeline listens on the project topic and refetches one row through a one-row read, like Phase 8 D23. A child's own changes don't send an event for its epic.** | No new event names. Not sending epic events for child changes avoids telling a reader of an epic that a hidden child changed. Their timeline, board and backlog still update from the child's events, which are rechecked per child. |
| D22 | Audit? | **No new audit events. Links, epics and dates are item edits, kept in item history like other fields.** | Matches how field edits work since Phase 5. |
| D23 | Migration? | **A generated migration: `epic` in the level check, `work_items.start_date` with the start ≤ due check, `link_types`, `work_item_links` with its checks and indexes, and the history field check with `parent`, `link` and `startDate`. A custom migration: built-in Epic types move to the `epic` level, and the four link types are seeded for existing organizations. The organization seed adds them for new ones.** Tested over Phase 8 data. | Same split as `0006`, `0008` and `0012`. |
| D24 | New packages? | **None.** | D17. |

## What is ported from the Knowledge Hub

Nothing. It has no epics, links between items or timeline.

## Tables

| Table | Purpose |
|---|---|
| `link_types` | Organization, built-in key, name, outward and inward phrases, whether it is symmetric |
| `work_item_links` | Organization, link type, source item, target item, created by, created at |

Also: `work_items.start_date`; `epic` in `item_types.level`; `parent`, `link` and `startDate` in the history field check. Rules across rows (an epic's parent, same project, the 500-link cap) are checked in commands and tested.

## Rules

- Every link, child, progress count, lane, timeline row and picker result passes `itemAccess` for the reader, for both ends of a link.
- A row, link or history entry about a hidden item is left out, never shown as hidden.
- `status_id` is still written only by the transition command and the status move job. Timeline dragging changes dates only.
- Live events carry IDs only, are sent after commit and rechecked per reader.
- History, audit, outbox and logs hold IDs only, never summaries or keys.

## In scope

1. The `epic` level, epic parents and the Epic field (C2, D1 to D3, D6).
2. Epic progress (D5).
3. Link types, links, the link picker and the Links section on the item screen (D7 to D12).
4. The start date (C1, D20).
5. The timeline: rows, bars, zoom, dragging, the dates dialog and dependency lines (D13 to D17).
6. Epic swimlanes and the backlog's epics panel (D18, D19).
7. Live updates and history (D12, D21).
8. The migrations (D23).

## Out of scope

Changing a subtask's parent (D4); levels above epic and plans across projects (6.5, area 6 Later); editing link types (Phase 20); cloning and "clones" links made automatically (Phase 18); filtering by epic or link in the list view and filter language (Phase 14); epic and link notices (Phase 13); custom fields on the timeline (Phase 10); ranking epics on the timeline.

## Tests

- **Unit:** which parents each level may have; type changes across the epic level refused; start and due rules; epic progress with Done, missing estimates and subtasks; link direction and symmetric storage; timeline layout (bar positions for each zoom, markers for one date, dependency clash detection, snapping a drag to days).
- **Integration:**
  - hierarchy: set, change and clear an epic, with history and stale-value conflicts; refused for an epic in another project, a hidden epic, an epic's own parent and a subtask; children and progress count only visible items; existing subtasks under an epic still read;
  - links: add from either end, symmetric and directed, duplicate returns the existing link, self links refused, across projects, the 500 cap; removal; hidden ends left out of lists, counts and history; picker results only visible;
  - dates: `setItemDates` with both shown values, conflicts, start after due refused, history;
  - timeline: rows, children, caps, hide done; the one-row read agrees with the full read and answers the same for hidden, missing and filtered-out items;
  - boards: epic lanes, hidden epics in "No epic"; backlog filter by epic;
  - live hub: links and epic changes reach only readers who can view each item;
  - upgrade over Phase 8 data: epics become epic-level, link types seeded, items and history unchanged, every new check holds.
- **Permission matrix:** every new read (links, picker, children, progress, timeline, timeline row, epic lanes, epics panel) and command (set epic, add and remove link, set dates) for every existing actor, with hidden and missing items compared exactly.
- **Browser:** a lead creates an epic, adds two stories from it and sees progress change when one is done; links one story as blocking the other, and a second browser sees the link; the timeline shows the epic, expanded children and the dependency line, and dragging a bar changes the dates on the item screen; the "Edit dates" menu at phone width; restricting a story removes its bar, its line and its link from another person's open screens; epic swimlanes on the board; the backlog's epics panel filters; axe on the timeline and the new sections in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migrations reviewed and applied over Phase 8 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No item text or keys in audit, outbox, job results or logs
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] No new packages
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 9? |
|---|---|
| A single browser spec against a cold `next dev` can time out in `beforeAll` (Phase 8 remaining issue) | Optional: I can raise the hook timeout for local runs if you want |
| The `.next/dev` stale-cache reload loop under `next dev` | No |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |
| `CLAUDE.md`'s Commands section still says "planned" | No; I can update it in this phase if you like |

## Required Phase Completion Report

`docs/Phase-9-Completion-Report.md`, with the same sections as before.
