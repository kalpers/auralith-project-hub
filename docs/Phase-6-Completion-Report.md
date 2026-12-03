# Phase 6 Completion Report

**Status: accepted by the owner, 2026-12-03. Committed as `0261444`; CI passed.**

## Summary

Work items now move through workflows: statuses in three categories, one workflow per project from a starter, transitions with rules, resolutions, and an editor that publishes versioned, audited changes.

- Each project has one workflow. Scrum and Kanban projects start with Software (Backlog, Selected, In progress, In review, Done). Basic projects start with Basic (To do, In progress, Done). In both, an item can move from any status into any other until a team adds rules.
- Every status change goes through one transition command. It enforces "Change status" (`items.transition`), which nothing checked before. It also enforces the workflow's transitions, any extra permission a transition needs, and fields that must be filled first.
- The item screen has a status menu. It lists the moves the reader may make; a move that needs empty fields shows which ones. Moving into Done asks for a resolution and defaults to Done. Leaving Done clears it.
- Project administrators edit a draft and publish it as the next version. Each version is kept as a snapshot and recorded in the audit log. If a removed status still holds items, the editor asks where they go, and a background job moves them.
- Everyone who can browse a project can read its workflow, as a diagram and as text. The Items list and Summary show each item's status, and the list sorts by status in workflow order.
- Open screens update when an item moves or a workflow is published.

C1 to C5 and D1 to D21 were built as approved on 2026-12-03. Details and differences decided while building are under Architectural decisions.

Nothing was ported. The Knowledge Hub has no item workflows. The status move is the first job kind on this repository's Phase 1 job runner.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. No new packages (D21).

## Policies

- **Two status writers (C1).** `work_items.status_id` is written only by the transition command (`src/workflows/transition-item.ts`) and the status move job (`src/modules/workflows/status-move-job.ts`). A new item takes its workflow's initial status. A test searches `src/` for anything else that updates the column and fails if it finds one. I added a fake writer on purpose and the test caught it.
- **The transition command (D11, D12)** does all of this in one transaction:
  - locks the item through `requireItemPermission` with `items.transition`, so hidden and missing items give the same `not_found`;
  - compares the status the screen showed with the current one;
  - finds a direct transition, or else a "from any" one;
  - checks the transition's extra permission and required fields, then the resolution;
  - writes history and announces the change.

  A refusal (`stale`, `no-transition`, `permission`, `fields`) rolls the transaction back, so the idempotency key can be used again, and the screen shows the reason. A retried request moves the item once.
- **Rules name permissions, never roles (C2).** "Administrators only" means `project.administer`.
- **Resolutions (C5, D10).** Four are seeded per organization: Done, Won't do, Duplicate and Cannot reproduce. Rank 1, Done, is the default. Editing the list waits for Phase 20. An item has a resolution exactly while its status is in the Done category. The command and the job keep it that way.
- **Publishing (D13)** validates the draft against D6 and refuses statuses from another workflow. It then does the following in one transaction, while holding the workflow row exclusively:
  - writes the live statuses and transitions;
  - marks removed statuses with `removed_at`, never deleting them (D3);
  - stores the snapshot in `workflow_versions`, which is append-only by trigger and for the runtime role;
  - audits the publish with counts only;
  - queues the status move if any item needs it;
  - tells open screens.
- **Locks.** The transition command and item creation take a key-share lock on the workflow row, and publishing takes an exclusive one. That way an item can't land in a status that a publish running at the same moment is removing.
- **The status move (C1, D14)** handles 200 items per batch, one transaction each. It covers:
  - items in removed statuses, which go to the targets the administrator chose;
  - items whose status changed category, whose resolution is set or cleared.

  It locks each item, writes history (field `status-moved` and, where it changed, `resolution`) as the publisher, and announces each item. Each batch picks the items that still need a change. A batch that runs again therefore repeats nothing, and an item someone moved in the meantime is skipped. A second publish waits until the move ends. A failed or cancelled move can be started again.
- **Who sees what (D15).** Anyone who can browse a project sees the published workflow. Only people who administer it see:
  - the draft and the editor;
  - the versions;
  - the progress of a status move;
  - how many items are in each status. This count includes restricted items, as the Restricted items list already does, with no summaries.
- **Live updates (D17).** A move sends the usual item `updated` event. Publishing sends a new content-free project event, `workflow`. The hub sends it as `project.refresh` only to streams on that project whose reader can still view what the stream shows: the project for a list, the item for an item screen.
- **Audit (D16)** records `workflows.published` (version, counts, job ID), `workflows.status-move-finished` (version, counts) and `workflows.status-move-restarted` (job ID), with no names.

## Architectural decisions

As approved in `docs/Phase-6-Workflows-Implementation-Plan.md`. Details decided while building, including the differences from the plan's wording:

- **The workflow screen is a project page, not a Settings tab.** D18 said "a Workflow tab, read only for members", but Settings opens only for administrators. The page is at `/projects/KEY/workflow`, under "Workflow" in the project sidebar. Members see the diagram and text; administrators also get the editor.
- **A separate history field for workflow moves.** History marks moves made by the job with field `status-moved`, shown as "moved the item from X to Y by changing the workflow".
- **Starter versions have no publisher.** `workflow_versions.published_by_user_id` is empty for the starter that a new project or the upgrade creates, and the screen calls it "the starter workflow".
- **Editor details.**
  - A new status gets a "from any" transition into it, so it can be reached straight away.
  - The diagram shows statuses in order. Forward moves are arcs above, backward moves are arcs below, and "From any status" is written in the box. Names are shortened in the picture but shown in full in the lists beside it.
  - After a save or publish, the editor starts again from the server's new version and keeps its message.
  - If another administrator changes the workflow while someone has unsaved edits, those edits are kept and marked. Saving them is then refused, because the save carries the version the edits started from.
- **Restarting a status move** (`restartStatusMove`) is a new operation. D14 implies it, since a failed move would otherwise leave items in removed statuses. It is audited and is in the permission matrix.
- **The job's total** counts items in removed statuses plus items in a recategorized status whose resolution no longer fits, so the progress can reach the total.

## Migrations

| Migration | Contents |
|---|---|
| `0007_workflows` | Tables `workflows`, `workflow_statuses`, `workflow_transitions`, `workflow_versions` and `resolutions`. `work_items.status_id` (nullable for the backfill) and `resolution_id`, with an index on (project, status). Checks on names, categories, positions, rule permissions, required fields and self-transitions. Unique live status names (case-folded), one live initial status, and unique transitions. The history field check gains `status`, `status-moved` and `resolution`. Generated. |
| `0008_workflow_seeds_and_backfill` | The append-only triggers on `workflow_versions`. It seeds the resolutions, gives each existing project its starter (statuses, transitions and version 1 snapshot), and puts every existing item in its initial status, with no history rows (D20). Custom (`drizzle-kit generate --custom`). |
| `0009_work_item_status_required` | `status_id` NOT NULL. Generated after the backfill. |
| `0010_workflow_job_reference` | `workflows.move_job_id` becomes `ON DELETE SET NULL`. Generated. |

0010 fixes a bug I found while testing. The hourly job cleanup (`deleteOldFinishedJobs`) would have failed once a workflow pointed at a finished job more than 30 days old. The jobs integration tests caught it. I added a migration rather than editing 0007, because 0007 was already applied to the development database.

All four were reviewed and applied with `npm run db:migrate` to the development database, which held Phase 5 data. `db:generate` reports no changes. The runtime role is append-only on `workflow_versions`, and the integration tests ran as that role.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Not run again. No packages changed; `package.json` and the lock file are untouched |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's 4 moderate findings |
| `npm run test:unit` | 418 passed (22 files) |
| `npm run test:integration`, as the runtime role | 1,523 passed (20 files) |
| `npm run test:e2e` against `next dev` | 35 passed in total. The full run passed 26; `accounts.spec.ts` failed only because its page list lacked the new screen (fixed) and then passed 9 of 9 on its own (details in the next row) |
| `npm run test:e2e` with `CI=1` against the production build | 35 passed, no retries |
| `next dev` cache | The stale `.next/dev` reload loop came back twice after I edited source between runs: sign-in clicks failed, and once `page.goto` was aborted. Deleting `.next/dev` fixed it both times, as in Phase 5 |
| `db:generate` | No changes; migrations reviewed |
| Permission matrix | `item-matrix.test.ts` now has 39 operations for 15 kinds of actor, 640 tests. The 7 new operations are the transition, the workflow view, the draft save, the discard, publish, restart, and the transition on a restricted item. The transition joins the exact comparison of hidden and missing items. The test still fails if an operation is exported without an entry |
| Rules broken on purpose | Skipping a transition's extra permission failed 1 test. Adding a third writer of `status_id` failed the C1 search. Both were reverted, and the files were compared with copies |
| Names in audit, outbox, jobs and logs | After the production browser run, none of the 74 audit rows (3 of them workflow events), the outbox rows or the job rows held a status, item or resolution name the tests typed. The web server's output from that run held none either |
| Theme tokens | No new tokens. Categories use `hover`/`control` (To do), `info` (In progress) and `success` (Done), and the name is always shown. The raw-color test passes |
| Atlassian names, icons, colors or copy | None in the changed and new files outside `docs/`. The sidebar icon is Lucide's `GitBranch` |
| Secrets | None in the changed and new files |
| CI | Passed on GitHub Actions for `0261444` |

## Tests executed

- **Unit:**
  - `workflow-rules.test.ts` (22 tests): both starters and the template mapping, every D6 rule, names, picking a transition (direct, from any, none), required fields, resolution rules, diffing a draft, and refused definition shapes.
  - `live-rules.test.ts` adds project events.
- **Integration:**
  - Workflows (`workflows.test.ts`, 19 tests):
    - starters per template, and new items in the initial status; sorting the list by status;
    - the command: from-any moves, history and resolution rules; refused resolutions; stale statuses; idempotent retries, including two at once; direct transitions, extra permissions and required fields, with the screen's list of moves; viewers refused; restricted and missing items not found; another workflow's status refused;
    - drafts with version conflicts, and discarding;
    - invalid and borrowed definitions refused;
    - renames, swaps, new statuses and a new start, with the snapshot and audit;
    - snapshots append-only as the runtime role;
    - removing used statuses: targets required, removed rows kept, the job's moves, history and audit, a second publish refused while it runs;
    - category changes setting and clearing resolutions;
    - more than one batch, across a lapsed lease, skipping an item moved in the meantime;
    - restarting a failed move;
    - cleaning up old jobs;
    - the C1 search.
  - Live hub (2 more tests): a move reaches readers who can view the item and no one else; a publish refreshes the project's lists and item screens with no IDs, but not a stream whose reader can't see its item, and not other projects.
  - Upgrade (`phase-6-upgrade.test.ts`): Phase 4 and Phase 5 migrations, data, then Phase 6. It checks the resolutions, each template's starter against `workflow-rules.ts`, the version 1 snapshots, initial statuses, and that no history was written.
  - The seed creates the resolutions, and the table list includes the new tables.
  - The permission matrix, and every earlier test.
- **Browser (`workflows.spec.ts`):**
  - A member reads the workflow and has no editor; a new item starts in Backlog.
  - An administrator requires a due date on the move into In review and publishes. A member's open item screen lists the move as needing a due date without reloading. After the date is set, the move works, and a second browser sees it.
  - Moving into Done asks for a resolution and shows it in both browsers. Moving back from the other browser clears it and appears in the first.
  - Removing Selected while an item is in it asks for a target. The item moves to Backlog through the job, and its history says so.
- **Accessibility:** axe passes in both modes and at 320 px on the workflow page (with the editor), the open status menu, and the resolution choice.

## Screenshots

The look-and-feel test saves every screen, now including the workflow page and the open status menu, in both modes and at phone width. They aren't committed. To make them again:

```text
$env:SCREENSHOT_DIR = "<folder>"; npm run test:e2e
```

## Not tested

- Large workflows on a phone. The diagram scrolls sideways in its own region; I checked starters and small edits, not 50 statuses.
- Status moves of thousands of items. Batching is tested past one batch (205 items); speed is measured in Phase 21.
- More than one web process. The job runner's leases cover it, but only one process was run.
- Screen readers by hand, Windows high-contrast mode, and browsers other than Chromium, as in earlier phases.

## Files changed

New:
- Docs: `docs/Phase-6-Workflows-Implementation-Plan.md`, this report.
- Migrations: `drizzle/migrations/0007_workflows.sql`, `0008_workflow_seeds_and_backfill.sql`, `0009_work_item_status_required.sql` and `0010_workflow_job_reference.sql`, with their snapshots.
- Schema: `src/db/schema/workflows.ts`.
- Modules:
  - `src/modules/workflows/` (`workflow-rules` and its test, `workflows`, `status-move-job`);
  - `src/workflows/transition-item.ts`.
- Screens and actions:
  - `src/app/projects/[key]/workflow/page.tsx`;
  - `src/app/projects/workflow-actions.ts`.
- Components: `status-lozenge`, `status-field`, `workflow-diagram`, `workflow-editor`, `restart-status-move`.
- Tests:
  - integration: `tests/integration/workflows/workflows.test.ts`, `tests/integration/database/phase-6-upgrade.test.ts`;
  - browser: `tests/e2e/workflows.spec.ts`.

Changed:
- Schema: `work-items.ts` (status, resolution), `index.ts`, `src/db/roles.ts` (append-only `workflow_versions`), the migration journal.
- Modules:
  - `work-items/work-items.ts`: status on create, lists, the item and history, and the moves offered;
  - `work-items/item-rules.ts`: history fields and the status sort;
  - `projects/projects.ts`: the starter on create;
  - `organization/ensure-organization.ts`: resolutions;
  - `live-updates/`: project events;
  - `auditing/audit-event-definitions.ts`;
  - `infrastructure/jobs/job-kinds.ts`.
- HTTP and actions: `page-data.ts`, `src/app/items/actions.ts` (transition).
- Screens: the item screen (status, resolution, subtask statuses), the items list (status column), the project summary (statuses).
- Components: `item-history`, `project-sidebar`.
- Tests:
  - helpers: `projects.ts`, `item-accounts.ts` (takes a project key), `look-accounts.ts`;
  - integration: `migrations-and-seed.test.ts`, `live-hub.test.ts`, `item-matrix.test.ts`;
  - browser: `look-and-feel.spec.ts`, `accounts.spec.ts`.

## Risks

- No new accepted risks. ADMIN-001, ITEMS-001 and DEV-001 are unchanged, and Phase 6 is none of their review triggers.
- **Item counts per status, for administrators.** These counts include restricted items an administrator can't open. They reveal how many exist, as the Restricted items list already does, and nothing about them.
- **The status move skips transition rules (C1).** This is by design: the administrator chose the targets. History names the publisher and says the workflow moved the item.

## Remaining issues

- During the first runs of `workflows.spec.ts`, one live update took longer than the 2-second limit: the second browser didn't show a move. It didn't happen again in the next three runs, including the production one. `next dev` printed "The destination stream errored while writing data" around the same time, as it did in Phase 5. I haven't found the cause, and I'm watching for it.
- A workflow's job progress on its page updates as moved items announce themselves, not on a timer. A move whose items all fail stays as last shown until the page is reloaded.
- From earlier phases:
  - the owner role is a PostgreSQL superuser, and `db:migrate` and `admin:create` use development dependencies (Phase 22);
  - integration tests leave `auralith_projects_seed_test`, `auralith_projects_upgrade_test` and now `auralith_projects_upgrade6_test`;
  - the GitHub repository is private, as confirmed by the owner on 2026-12-03, and becomes public once the application is complete;
  - `CLAUDE.md`'s Commands section still says the commands are "planned".

## Next-phase readiness

Phase 7 (boards) can be planned after your review. These pieces are ready for it:
- Board columns can map to `workflow_statuses` and use their `position`.
- A drag should call `transitionItem` with no resolution, so a move into Done gets the default, and show the `TransitionRefusedError` reason when it is refused (4.2).
- A board stream can use the existing project topic, which already receives `workflow` refreshes.
