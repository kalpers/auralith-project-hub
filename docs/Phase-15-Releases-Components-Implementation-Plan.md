# Phase 15: Releases and Components Implementation Plan

**Status: approved by the owner as recommended, 2026-12-06 (C1 to C5 and D1 to D31). The backlog's "Open the full form" sprint fix stays out of this phase.**

## Purpose

Add components (1.5) and area 13:

- components that group items within a project, each with an optional default assignee (1.5);
- versions with a name, description, start and release date (13.1);
- fix versions and affects versions on items (13.2);
- releasing a version, with a choice for its unfinished items: move them to another version or leave them (13.3);
- progress and release notes grouped by item type, from items the reader can view (13.4);
- archiving released versions (13.5).

It also keeps Phase 14's promise (its C2): `component`, `fix version` and `affects version` join the filter language, the builder, list columns and bulk edit.

Release approvals and deployment tracking are Later (area 13). The Roadmap doesn't mark this phase "port", and the Knowledge Hub has nothing like versions or components, so nothing is adapted from it.

## Starting state, checked 2026-12-06

- `main` at `3ac4484`. Phase 14 accepted; the working tree is clean. Migrations `0000` to `0024`.
- No components or versions. `releases.manage` is defined (Phase 4 D16) and held only by Administrator by default (D17); Member may be given it (D18). Nothing enforces it yet.
- Items keep multi-value fields in join tables (`work_item_labels`). Every field change writes history through `writeHistory`, which also queues notices for watchers; `writeHistoryForItems` doesn't (Phase 13 C5).
- Sprints are the nearest pattern: per-project rows with a name, dates, a lifecycle `state`, `version`, soft delete so history can still name them, and a completion command (`src/workflows/complete-sprint.ts`) that moves hidden items with visible ones and counts only visible ones (Phase 8 C2).
- The filter language's fields are one table (`filter-fields.ts`). A subtask's sprint is its parent's (`effectiveSprint` in `compile.ts`). Labels are a list column that can't be sorted.
- Bulk edit (`src/workflows/bulk-edit.ts`) changes fields item by item with skip reasons. Its transition change needs all items in one project.
- Background jobs run batched, resumable steps; the workflow status move (Phase 6 C1) is a job queued by a command.
- Project sidebar: Summary, Backlog, Board, Timeline, Items, Workflow, Settings.
- `docs/accepted-risks.md`: ADMIN-001 (C4 below), ITEMS-001 (its triggers are exports, moves and any new place a key is shown; C5 below), DEV-001 unchanged.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | Phase 13's plan listed "notices for releases (Phase 15)" as out of scope, but 11.2, the approved list of notices, doesn't include releases. | **No release notices. Releasing, archiving and editing versions send content-free live events only. Adding or removing an item's versions or components is a field change, so watchers hear of it as usual (11.2). Unfinished items moved by a release send no notices of their own, as with sprint completion (Phase 13 C5).** | 11.2 is the approved list. A notice per item moved would flood watchers for one action. |
| C2 | Releasing with "move unfinished items" (13.3) changes every unfinished item in the version, which has no size limit. `CLAUDE.md` says more than a few hundred items run as a batched job. Sprints avoided this with a 300-item cap (Phase 8 D3), but a cap on versions would refuse real releases, and refusing because hidden items push the count over the cap would show that they exist. | **Releasing marks the version released in one transaction, and in the same transaction queues a `versions.move-unfinished` job that moves the unfinished items in batches of 100. Hidden items move with visible ones, as in Phase 8 C2. Dialogs and the job's progress count only items the person can view.** | No limit, no leak, and the rule on large work holds. The same shape as Phase 6's status move job. |
| C3 | 13.5 says released versions can be archived. Teams also abandon versions that never ship. | **Only released versions can be archived, as 13.5 says. An abandoned unreleased version can be deleted once no item uses it (D8), or released with its items moved.** | Keeps to the approved decision. Say if you want unreleased versions archivable too. |
| C4 | ADMIN-001: an organization admin signed in as a user acts with that user's project roles. | **Keep ADMIN-001, with its scope naming versions and components (create, edit, release, archive, delete, and items' versions and components), and no new controls.** | Already covered by the Phase 4 scope ("the user's project roles"). Naming it keeps the record complete, as Phases 11 to 14 did. |
| C5 | ITEMS-001: a version's progress, item list and release notes are new places keys and counts appear. | **Keep ITEMS-001 unchanged. Progress, lists, counts and release notes use only items the reader can view, and never mention hidden ones.** | Reveals nothing new. Not a listed trigger; noted for completeness. |

## Decisions for the owner

### Components (1.5)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | What is a component? | **A project's named group: name (1 to 100 characters, unique per project ignoring case), description (plain text, up to 1,000 characters), optional default assignee, `version`. Up to 200 per project.** | 1.5. Plain text avoids a second rich text field nobody asked for. |
| D2 | Who manages them? | **Creating, editing and deleting: `project.administer`. Seeing them: `project.browse`.** | 1.5 sits under projects, and 12.2 has no components permission. Code checks the permission, never the role. |
| D3 | Default assignee? | **Chosen from people who hold `items.be-assigned` in the project. When an item is created with no assignee, it takes the default assignee of its first component by name that has one who can still be assigned. Only at creation; adding a component later changes nothing. A default who can no longer be assigned shows "Can't be assigned" on the components screen.** | 1.5. Creation is when the question "who picks this up?" is asked. Rechecking keeps assignments valid. |
| D4 | On items? | **Any item, subtasks included, may have up to 20 components. Edited with `items.edit`.** | Components describe the work itself, which a subtask may differ in. |
| D5 | Deleting? | **Only when no item uses it. Otherwise the screen says how many items it has (only the ones the reader can view) and links to a search for them, from which bulk edit can remove it. The row is soft deleted so history still names it.** | Removing it from thousands of items is bulk edit's job, which already skips and reports. No second mass-change path. |

### Versions (13.1, 13.5)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D6 | What is a version? | **`project_versions`: project, name (1 to 100 characters, unique per project ignoring case), description (plain text, up to 1,000), start date and release date (both optional; release on or after start), `state` `unreleased`, `released` or `archived`, `released_at`, `version`, `deleted_at`. Up to 500 per project.** | 13.1. Constrained text states, as `README.md` 8 asks. |
| D7 | Order? | **By release date, empty dates last, then start date, then name. No manual ordering.** An unreleased version whose release date is before today (the organization's time zone, Phase 13 C2) shows "Overdue". | Dates already say the order. Manual ordering adds a screen and a rule for nothing 13.1 asks. |
| D8 | Who does what? | **Seeing versions: `project.browse`. Creating, editing, releasing, unreleasing, archiving, unarchiving and deleting: `releases.manage`. Deleting only when no item uses it, soft deleted like D5.** | 12.2's manage releases. Same deletion rule as components. |
| D9 | Unreleasing and unarchiving? | **Allowed, with `releases.manage`, to correct mistakes. Unreleasing clears `released_at` and keeps the release date. Items moved by the release stay where they went.** | A wrong click shouldn't need the database. |

### Items' versions (13.2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D10 | How are they stored? | **`work_item_versions`: item, version, kind (`fix` or `affects`); unique per item, version and kind; up to 20 of each kind per item. Same project only.** | One table for both kinds, as labels use one. |
| D11 | Which items? | **Epics and standard items. Subtasks have none of their own and follow their parent: the item screen shows the parent's, read only, and filters match a subtask through its parent.** | As sprints do (5.1, Phase 8 D2): parent and subtask can never disagree. |
| D12 | Which versions can be chosen? | **Fix and affects versions: unreleased or released. Archived versions can't be newly chosen and are hidden from pickers, but stay on items, shown with "(archived)".** | 13.5: archiving tidies the lists without rewriting history. Affects versions are usually released ones. |
| D13 | Editing? | **On the item screen and the create form, with `items.edit`, as other fields: version conflicts (2.9) and history. History fields `components`, `fix-versions` and `affects-versions` hold ID lists, shown by current names, with "(deleted)" where needed.** | `README.md` 4: every change writes history. IDs, so renames don't rewrite it. |

### Releasing (13.3) and release notes (13.4)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D14 | Releasing? | **A command, `src/workflows/release-version.ts`, with `releases.manage`, the version's `version` and an idempotency key (`README.md` 7.5). The dialog asks for the release date (the planned one, or today) and, if there are unfinished items the person can view, either "Move them to" an unreleased version or "Leave them". Unfinished means not in a Done-category status.** | 13.3, and `README.md` 5 names `release-version`. |
| D15 | The move (C2)? | **The `versions.move-unfinished` job replaces the released version with the target as a fix version on each item still unfinished and still in it, 100 per batch, one transaction each, with a `fix-versions` history row by the person who released. Affects versions are untouched. The version screen shows "Moving unfinished items" with the count the person can view while it runs. Deleting or archiving the target is refused until the job ends.** | Only fix versions say where work will ship. Rechecking each batch skips items finished meanwhile. |
| D16 | Progress? | **Each version shows counts of the reader's viewable items with it as a fix version, by status category (To do, In progress, Done), as a bar with numbers.** | 13.4, limited to what the reader can view (8.3). |
| D17 | Release notes? | **A Release notes tab on the version screen: the reader's viewable items with that fix version in a Done-category status, grouped by item type in type order, each as key and summary, linking to the item. "Copy as text" copies the same as plain text. Unfinished items aren't listed; a line says how many of the reader's viewable ones there are.** | 13.4. Notes describe what shipped. Plain text pastes anywhere without HTML. |

### Screens

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D18 | Where? | **Project sidebar gains Releases and Components for everyone with browse, in every template. `/projects/KEY/releases`: Unreleased, Released and Archived (collapsed) sections, each version with dates, state, Overdue and progress. `/projects/KEY/releases/<id>`: details, progress, its items (50 a page, linking to "Open in search"), Release notes, and the actions the person may take. `/projects/KEY/components`: name, description, default assignee and item count, with management for admins.** | Every member needs to see what's shipping and how work is grouped. |
| D19 | Item screen and create form? | **The Details panel gains Components, Fix versions and Affects versions with multi-choice pickers (Phase 3 components). The create form gains the same three, optional. The list view's side panel (Phase 14 D18) shows them.** | 2.3 lists them as standard fields. |
| D20 | Board and backlog? | **No changes.** Saved filters on `fix version` or `component` already work as board quick filters (Phase 14 D22). | Not in 13.x or 4.x. |

### Filters and bulk edit (Phase 14 C2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D21 | Filter language? | **Fields `component`, `fix version` and `affects version`, with `=`, `!=`, `in`, `not in`, `is empty` and `is not empty`. Values are names, matched ignoring case among projects the reader can browse; a name used in several projects matches each. Special values `released` and `unreleased` for the version fields (quote a version actually named that). Subtasks match through their parent for versions (D11).** | Phase 14 C2. Follows `sprint = active` (Phase 14 D4). |
| D22 | Columns and sorting? | **All three are list columns, shown as comma lists, not sortable.** | As labels: a list has no single value to sort by. |
| D23 | Builder? | **The three fields in the builder, with pickers listing the reader's viewable projects' components and versions, archived versions last.** | Both edit the same filter (8.1). |
| D24 | Bulk edit? | **Add or remove components, fix versions and affects versions. These changes need all chosen items in one project, as transitions do. Subtasks are skipped for version changes with the reason "Subtasks follow their parent's versions".** | Phase 14 C2 and D26. Names alone are ambiguous across projects. |

### Access, live updates, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D25 | Permissions? | **No new codes. `releases.manage` is enforced from now on; nothing else changes.** | 12.2 already has it (Phase 4 C6). |
| D26 | Live updates? | **New project events `versions` and `components` (IDs only, after commit), refreshing open release and component screens. Item changes send the usual item events, including each batch of the move job.** | Same as `sprint` (Phase 8 D18). |
| D27 | Audit? | **`versions.released`, `versions.unreleased`, `versions.archived`, `versions.unarchived`, `versions.deleted`, `components.deleted`, with IDs and counts only, never names or descriptions. Creating and editing aren't audited; item changes are in history.** | Phase 8 D20's pattern: lifecycle steps that affect many items. Names and descriptions are content. |
| D28 | Performance? | **Measured in integration: a version with 5,000 items shows progress and its first page within 1 second for a person in many projects.** | The load test stays Phase 21. |
| D29 | Migration? | **One generated migration: `project_components`, `project_versions`, `work_item_components`, `work_item_versions`, and the history check with the three new fields. No backfill. Tested over Phase 14 data.** | `CLAUDE.md`. Existing items have no components or versions, which is true. |
| D30 | Code layout? | **`src/modules/releases/` for versions and components (`README.md` 5 lists `releases`), `src/workflows/release-version.ts`.** | `README.md` 5 has no `components` module; area 13 puts them together. |
| D31 | New packages? | **None.** | |

## Tables

| Table | Purpose |
|---|---|
| `project_components` | Organization, project, name, description, default assignee, version, deleted at, created at |
| `project_versions` | Organization, project, name, description, start date, release date, state, released at, version, deleted at, created at |
| `work_item_components` | Item, component; unique per pair |
| `work_item_versions` | Item, version, kind (`fix`, `affects`); unique per item, version and kind |

## Rules

- Every progress count, item list, release note, picker, filter and column uses `itemAccess`.
- Hidden items move with visible ones on release and are never counted or named to the person (C2).
- A component or version is in the same project as the item that uses it.
- History records every change to an item's components and versions, including the release move.

## In scope

1. Components: table, screen, management, default assignee at creation (D1 to D5).
2. Versions: table, screens, lifecycle, deletion (D6 to D9, C3).
3. Items' components and versions: storage, item screen, create form, history (D10 to D13, D19).
4. Releasing, the move job, progress and release notes (D14 to D17, C1, C2).
5. Filter language, builder, columns and bulk edit for the three fields (D21 to D24).
6. Live events, audit, migration, ADMIN-001 update (D26, D27, D29, C4).

## Out of scope

Release approvals and deployment tracking (area 13 Later); release notices (C1); a backlog versions panel or board changes (D20); reports by version (Phase 16); versions on Home (Phase 17); moving items with their components and versions between projects (Phase 18); CSV (Phase 19); archiving unreleased versions (C3); manual version order (D7).

## Tests

- **Unit:** name, description, date and limit rules for components and versions; the version lifecycle (which steps are allowed from which state); the default assignee choice; Overdue in time zones; release note grouping and plain-text output; the filter fields, values and operators; bulk change validation for the three fields.
- **Integration:**
  - components and versions: create, edit, version conflicts, limits, deletion refused while used and allowed after, soft deletion keeping history names;
  - items: setting and clearing each kind, same-project only, subtasks' versions refused and read through the parent, archived versions refused as new values and kept as old, history rows, `changed` notices for watchers;
  - default assignee: applied at creation, skipped when the person can't be assigned or an assignee was chosen;
  - releasing: leave and move, the job moving hidden and visible items, skipping items finished meanwhile, history by the releaser, no per-item notices, idempotency, unreleasing, archiving and unarchiving, target protected while moving;
  - progress, the item list and release notes counting only viewable items, with a restricted item and its subtask;
  - filters: each field and operator, `released` and `unreleased`, names across projects, subtasks through their parent; columns; bulk add and remove with skip reasons;
  - live events after commit, audit rows without names;
  - performance (D28); upgrade over Phase 14 data.
- **Permission matrix:** every new read (releases screen, version screen, progress, item list, release notes, components screen, pickers, filters on the new fields) and command (create, edit, delete components; create, edit, release, unrelease, archive, unarchive, delete versions; set an item's components and versions) for every existing actor, on the open and restricted item and its subtask, hidden and missing compared exactly.
- **No text where it mustn't be:** after the browser run, audit, outbox, jobs, notices and logs hold no version or component names or descriptions.
- **Browser:** an admin creates components with a default assignee and a member creates an item that takes it; a release manager creates versions and sets fix versions; a reader sees progress and release notes without the restricted item; releasing with unfinished items moved to the next version, and the version screen updating live in a second browser; archiving; a filter on `fix version = unreleased`; a bulk edit adding a component; axe on the new screens and dialogs in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 14 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No names, descriptions, comments or secrets in audit, outbox, jobs, notices, logs or the repository
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 15? |
|---|---|
| `next dev` timing near the 2-second live limit (Phases 5, 10, 11) | No; reported as runs come out |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No, unless you want it here: the create form changes in this phase anyway (D19), so adding a sprint field would be small |
| "Count everything" at 550 ms (Phase 14) | No; Phase 21 |
| Archived projects should refuse changes | Version and component commands will use the same check as item edits, so it applies once archiving exists (Phase 18) |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-15-Completion-Report.md`, with the same sections as before.
