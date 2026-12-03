# Phase 6: Workflows Implementation Plan

**Status: approved by the owner as recommended, 2026-12-03 (C1 to C5 and D1 to D21).**

## Purpose

Add workflows (area 3): statuses in three categories (3.1), one workflow per project from a starter (3.2, 1.3), the workflow editor (3.3), "from any" transitions (3.4), transition rules (3.5), resolutions (3.6), and versioned, audited workflow changes that apply to existing items at once (3.7).

Every status change goes through one transition command (`README.md` 4), which enforces `items.transition` for the first time. Phase 5 left status out (its C1); this phase adds it and puts every existing item in its workflow's first status.

This phase isn't marked "port". The Knowledge Hub has no item workflows, so nothing is copied. The status move after a workflow change is the first real job on this repository's Phase 1 background job runner.

## Starting state, checked 2026-12-03

- `main` at `f767126`, clean. Phase 5 accepted, CI passed.
- Migrations `0000` to `0006`. `work_items` has no status or resolution. `projects.template` is `scrum`, `kanban` or `basic`; Phase 5 applied it to item types (`applyTemplateTypes`).
- `items.transition` exists in `PROJECT_PERMISSIONS` and Member's defaults, but nothing checks it.
- `work_item_history` fields are the seven editable fields plus `created` and `restriction` (`HISTORY_FIELDS`, with a check constraint). `writeHistory` and `announceItemChange` are the shared helpers.
- Live events (`ITEM_CHANGES`) are `created`, `updated` and `restricted`, all for one item.
- `src/infrastructure/jobs/`: the runner, leases and batches exist and are tested; `jobKinds` is empty.
- `src/workflows/` (the code folder for work across modules, `README.md` 5) doesn't exist yet.
- Priorities are a seeded organization list that can't be edited until Phase 20 (Phase 5 C4).
- `docs/accepted-risks.md`: ADMIN-001, ITEMS-001, DEV-001. None has a Phase 6 review trigger.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 3.3 asks where to move items when a used status is removed, and 3.7 applies changes to existing items at once. But `CLAUDE.md` says every status change goes through the transition command and the workflow's rules, and the removed status may have no transition to the chosen target. | **Allow exactly one other status writer: the status move that follows a published workflow change (D13). It skips transition rules, since the administrator chose the target, but locks each item, writes history (marked as a workflow change) and sends live events like the command. Nothing else may write `status_id`; a test searches the code for writers.** | Without it, a removed status could leave items stranded. Keeping the exception to one named, tested place keeps the rule meaningful. It needs your approval because it is an exception to a written rule. |
| C2 | 3.5 lets a rule name "a project permission or role". `CLAUDE.md` says code checks permissions, never role names. | **Rules name a project permission only. The editor explains the roles that hold each one, and "Administrators only" is `project.administer`.** | A rule naming a role would make code check role names. Roles are permission sets that admins adjust (12.3), so a permission says the same thing and stays right when roles change. |
| C3 | 3.3 says "visual editor". A drag-and-drop canvas is hard to use by keyboard, by screen reader and at 320 px, which every screen must pass. | **An editor made of a status list (add, rename, reorder, category) and a transition table, beside a diagram drawn from them (our own SVG, statuses colored by category, arrows for transitions). Editing happens in the list and table; the diagram updates as you edit.** The alternative is a canvas with `@xyflow/react` (MIT), plus the same list for keyboards. | One accessible way to edit, a picture to check it, no new package. A canvas would need a second, accessible editor anyway. |
| C4 | 3.5 asks for required fields "such as resolution", but transition screens (asking for fields during a transition) come later (area 3, Later). | **Required fields are checked, not asked for: a transition is refused naming the empty fields, so the person fills them first. Resolution is the one field asked during a transition, because 3.6 always needs it when entering Done.** | Asking for any field during a transition is a transition screen. Resolution has its own approved rule. |
| C5 | 3.6 needs a list of resolutions, and 16.2 (editing global lists) is Phase 20. | **Seed an organization-owned resolution list (Done, Won't do, Duplicate, Cannot reproduce), not editable until Phase 20**, as Phase 5 C4 did for priorities. | The list must exist now; no approved feature asks to edit it before 16.2. |

## Decisions for the owner

### Statuses and workflows

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Are statuses global or per workflow? | **Per workflow. Each project's workflow owns its statuses: name (1 to 40 characters, unique within the workflow without regard to case), category (`todo`, `in_progress`, `done`) and position.** | One workflow per project (3.2) and shared schemes later (12.9). A global list would let one project's rename change another's. Reports across projects use categories (3.1). |
| D2 | How are workflows stored? | **`workflows` (one per project, with the published version number and a `version` for concurrency), the live `workflow_statuses` and `workflow_transitions`, a `draft` JSON column for unpublished edits, and `workflow_versions` holding an append-only snapshot of each published version.** | Items and boards read the live tables, which are indexed. The draft lets an admin work without changing anything (D11). Snapshots make 3.7's versions real and auditable. |
| D3 | What happens to a removed status's row? | **It is kept with `removed_at`, never deleted. Removed statuses can't be targets or be offered anywhere, but history still shows their names.** | History stores status IDs (D16). Deleting rows would lose what an item's history means. |
| D4 | Which starter does each template get, and what is in them? | **Scrum and Kanban get Software: Backlog (To do), Selected (To do), In progress, In review (In progress), Done. Basic gets Basic: To do, In progress, Done. The first status is where new items start. Both starters have one "from any" transition into each status.** | 1.3 and 3.2. "From any" lets boards (Phase 7) move cards to any column until a team tightens its workflow. A fixed path would refuse most drags in a new project. |
| D5 | Where do new items start? | **The workflow's initial status, chosen by the admin (any live status, the first by default).** | Teams that skip a backlog step can start items in To do. |
| D6 | What makes a valid workflow? | **Checked on publish: 1 to 50 live statuses, at least one To do and one Done; the initial status is live; every status can be reached from the initial status; at most 200 transitions; no duplicate transition (same from and to, or two "from any" into one status); no transition from a status to itself.** | Unreachable statuses would trap nothing but confuse boards. A workflow without Done can't resolve anything (3.6). |
| D7 | Transitions? | **From one status, or from any (3.4), to one status. An optional name (1 to 40 characters), shown as "Move to *status*" when blank.** | Names like "Start work" read better on menus; most teams won't bother. |

### Rules and resolutions

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D8 | Who may make a transition (3.5, C2)? | **Always `items.transition` on the item, which a restriction removes as usual. A transition may also require one more project permission, such as `project.administer` for "Administrators only".** | The base permission keeps 12.2 meaningful; the extra one is the rule. |
| D9 | Which fields can be required (3.5, C4)? | **Assignee, due date, labels and description in Phase 6. Phase 10 adds custom fields to the same list.** Summary, type, priority and reporter always have values. | Only fields that can be empty are worth requiring. |
| D10 | Resolutions (3.6)? | **`resolutions`, seeded per organization (C5), and `work_items.resolution_id`. Entering a Done status sets a resolution: the person chooses it on the item screen, defaulting to Done; a caller that sends none (such as a board drag in Phase 7) gets Done. Moving between Done statuses keeps it unless another is chosen. Leaving Done clears it. The command enforces "set exactly when in a Done status".** | 3.6. A default means a drag never needs a dialog. |

### The transition command

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D11 | Where does the command live and what does it check? | **`src/workflows/transition-item.ts` (`README.md` 5), in one transaction: lock the item through `requireItemPermission` with `items.transition`; compare the status the browser showed with the current one, returning a conflict with the current status if they differ (2.9, as Phase 5 D15); find the transition from the current status (or from any) to the target; check its permission and required fields; set status, resolution, `version` and `updated_at`; write history; announce. Each refusal has a code and a reason the screen shows.** | One command, as the README requires. Boards in Phase 7 call the same command and show the same reasons (4.2). |
| D12 | Idempotency? | **The command takes an idempotency key (`README.md` 7.5), through `run-idempotent`.** | A retried transition must not apply twice, for example after the item moved on. |

### Editing and publishing

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | How are changes made and applied (3.3, 3.7)? | **Admins edit a draft, saved with the workflow's `version` so two admins can't overwrite each other. Publishing validates (D6) and, in one transaction, updates the live tables, writes the version snapshot and audits it. If removed statuses still hold items, publishing first asks for a target status for each, and queues a status move job (C1). Changing a used status's category is allowed; the same job sets Done as the resolution for items entering Done, and clears it for items leaving.** | 3.7: a publish is a version and applies at once. A draft stops half-finished edits reaching boards. One job handles every item a change touches, in batches. |
| D14 | How does the status move job work? | **Kind `workflows.move-statuses`, 200 items a batch, one transaction each. It locks each item still in a removed status, moves it, writes history and announces it. Items already moved by someone are skipped. While it runs, items in a removed status can still be viewed and moved by "from any" transitions, and the workflow can't be published again. The settings screen shows progress.** | `CLAUDE.md`: more than a few hundred items runs as a batched job. One path for every size is simpler to test than a small-change shortcut. |
| D15 | Who can do what? | **`project.administer` edits, publishes and sees versions. Anyone with `project.browse` sees the published workflow (diagram and transitions, read only), never the draft.** | Members should know what moves are allowed; drafts are the admin's work in progress. |
| D16 | History and audit? | **History gains `status` and `resolution` fields, stored as IDs and shown by current names (removed statuses keep theirs, D3). Moves by the job record field `status` with the change marked as a workflow change. Audit gains `workflows.published` (version, counts of statuses and transitions added, changed and removed, the job ID) and `workflows.status-move-finished` (counts). No names in audit.** | 9.3 and 3.7. History is the item record; audit is for administration. |

### Live updates, screens and migration

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D17 | Live updates? | **A transition sends the existing item `updated` event. Publishing sends a new content-free project event, `workflow`, so open list and item screens refetch their statuses and transitions.** Events still carry IDs only and are rechecked per reader. | `README.md` 3. A changed workflow changes what every open item screen may offer. |
| D18 | Screens? | **Item: a status button showing the status, which opens a menu of transitions the person may make, with unavailable ones listed with their reason (missing fields); a resolution choice when the target is Done; resolution in the details panel. Items list: a status column, sortable in workflow order. Settings: a Workflow tab, read only for members and the editor for admins (C3), with publish, the move targets, job progress and versions.** | 3.3 and 3.6. Showing why a move is unavailable saves a refusal. |
| D19 | Status colors? | **Lozenges colored by category with existing tokens (To do `muted`, In progress `info`, Done `success`) and always showing the name, so color is never the only signal.** | Phase 3's tokens; our own look. |
| D20 | Existing projects and items (Phase 5 C1)? | **A generated migration adds the tables and nullable `status_id` and `resolution_id`. A custom migration seeds resolutions, creates each existing project's starter workflow as version 1 (D4), puts every item in its initial status, and then makes `status_id` NOT NULL. No history rows for the backfill.** New projects get their starter in `createProject`, as item types do. | One upgrade path, tested over Phase 5 data. History needs an actor, and nobody changed these items. |
| D21 | New packages? | **None.** | The diagram is our own SVG (C3). |

## What is ported from the Knowledge Hub

Nothing. It has no item workflows. The batched job runner used by D14 was ported in Phase 1 and lives in this repository.

## Tables

| Table | Purpose |
|---|---|
| `workflows` | Project (unique), published version, initial status, draft JSON, version |
| `workflow_statuses` | Workflow, name, category, position, removed at |
| `workflow_transitions` | Workflow, from status (null for "from any"), to status, name, required permission, required fields |
| `workflow_versions` | Workflow, version, snapshot JSON, published by, published at (append-only) |
| `resolutions` | Organization, name, rank (seeded) |

Also: `work_items.status_id` (NOT NULL after the backfill) and `resolution_id`, with an index on (project, status); history fields `status` and `resolution`; the append-only trigger and runtime grants for `workflow_versions`; checks on names, categories, positions and required field codes. Rules across rows (D6, D10) are checked in commands and tested.

## Rules

- `status_id` is written only by the transition command and the status move job (C1).
- Every status read for an item goes through `itemAccess`; the workflow itself is readable with `project.browse`.
- Live events carry IDs only, are delivered after commit and are rechecked per reader.
- Audit, outbox, job results and logs hold IDs and counts only, never status or item names.

## In scope

1. The tables, triggers and migrations above, with the backfill (D20).
2. Statuses, starters, workflow validation and resolutions (D1 to D10, C5).
3. The transition command with idempotency (D11, D12), enforcing `items.transition`.
4. Drafts, publishing, versions, the status move job, audit and history (D13 to D16, C1).
5. Live events for transitions and publishes (D17).
6. The screens above (D18, D19, C3).

## Out of scope

Boards and columns (Phase 7); backlog and sprints (Phase 8); parent and subtask status rules; per-type workflows, transition screens and approvals (area 3, Later); custom fields as required fields (Phase 10); notifications for status changes (Phase 13); filtering by status or category (Phase 14); editing resolutions (Phase 20); rolling back to an earlier version.

## Tests

- **Unit:** workflow validation (every D6 rule); starters for each template; finding the transition for a move (direct and from any); required-field checks; resolution rules entering, within and leaving Done; draft diffing into added, changed and removed statuses and transitions.
- **Integration:**
  - the transition command: allowed and refused moves with their codes, extra permissions, required fields, resolution defaults and clearing, stale shown status, idempotent retry, restricted items, history rows, live events after commit only;
  - drafts and publishing: concurrent draft saves conflict, invalid workflows refused, version snapshots append-only as the runtime role, audit rows without names;
  - the status move job: moves in batches across a crash, skips items already moved, sets and clears resolutions on category changes, writes history and events, refuses a second publish while running;
  - a search over `src/` that finds no other writer of `status_id` (C1);
  - migration over Phase 5 data: every project gets its starter and every item its initial status.
- **Permission matrix:** transition, the workflow view, the draft, save, publish, versions and job progress for every Phase 5 actor, with hidden and missing items compared exactly.
- **Browser:** an admin adds a status and a rule requiring an assignee, then publishes; a member's open item screen updates, the move is listed as unavailable with the reason, and works after assigning; moving into Done asks for a resolution and leaving clears it; removing a used status asks for a target and the items move; two browsers on one item see each other's transitions; axe on every new screen in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; migrations reviewed and applied over Phase 5 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No status, item or project names in audit, outbox, job results or logs
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 6? |
|---|---|
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |
| Integration tests leave `auralith_projects_seed_test` and `auralith_projects_upgrade_test` | No |
| Is the GitHub repository private? | No, but please confirm when convenient |
| `CLAUDE.md`'s Commands section still says "planned" | No; I can update it in this phase if you like |
| `next dev` "destination stream errored" message during appearance reloads | Watched; reported if it returns |

## Required Phase Completion Report

`docs/Phase-6-Completion-Report.md`, with the same sections as before.
