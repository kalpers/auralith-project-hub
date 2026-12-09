# Phase 18: Moving, Cloning, Archiving, Trash and Deleting Implementation Plan

**Status: approved by the owner, 2026-12-09, as recommended. Implemented; see `docs/Phase-18-Completion-Report.md`.**

## Purpose

Build the lifecycle features the Roadmap lists for this phase:

- 1.6 archive a project (read only, hidden from pickers); only an organization admin deletes it for good, without gaining access to its items;
- 1.7 change a project's key, old keys redirect;
- 2.7 clone an item (optionally subtasks and links; never comments, history or work logs);
- 2.8 move an item to another project, with a new key, a redirect from the old key, and a list of unused fields shown before confirming;
- 2.10 delete an item with confirmation, into a project trash for 30 days.

The Roadmap title also says "across SBUs". Moving an item between projects in different SBUs is covered by 2.8. Moving a *project* to another SBU is not in an approved feature; see C5.

## Starting state, to confirm when the plan is approved

Checked 2026-12-09 from the repository, to be rechecked before coding:

- `main` at `fe8f555`; Phase 17 is accepted. The working tree has an uncommitted change to `docs/Phase-17-Completion-Report.md` and the demo data tooling mentioned in Phase 17 C5. Phase 18 leaves them alone and commits only its own files.
- `projects` has no archived state, no key history and no deleted state. `README.md` section 3 and rule 4 already promise "not archived, for any change" and key redirects.
- Permissions: `items.delete` exists (members don't hold it by default), `project.administer`, `sbu.create-project`. There is no move, clone or archive code.
- `README.md` lists `move-item` and `delete-project` under `src/workflows/`, and "trash purge" among the scheduled jobs inside the web process.
- Earlier phases carried "archived projects should refuse changes" and "archived projects are left out of Home" (Phase 17 D6) to this phase.
- `docs/accepted-risks.md`: ITEMS-001 names "moving items between projects and key redirects (Phase 18)" as a review trigger (C1). ADMIN-001 gains the new project actions (C2).

## Port

Not a port phase. Nothing is copied from the Knowledge Hub, and nothing is imported from it.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | ITEMS-001 review trigger: key redirects can reveal that an item exists or where it went. | **A redirect from an old key answers only a reader who can view the item at its new location. A reader who can't, and a key that never existed, get the same not found. Old keys are never reused by a new item or project. Nothing shows a hidden item's new key.** Keep ITEMS-001 unchanged. | Same identical-response rule as every other read path. |
| C2 | ADMIN-001: an organization admin signed in as a user could archive, restore, move, clone, trash and delete items as that user. | **Keep ADMIN-001 with its scope naming these actions and no new controls.** The organization admin's own permanent project delete (1.6) is a separate, audited action that never grants item access. | Same reasoning as Phases 14 to 17. |
| C3 | Permanent project delete: an organization admin has no automatic project access (rule), yet must remove all its items. | **A background job deletes the project and its items without reading them. The admin sees only the project name, key, SBU and item count of the whole project (not per item), types the key to confirm, and the audit records the project ID and key, never content.** Only archived projects can be deleted. | 1.6 says delete without gaining access. A total count leaks nothing beyond what the archive step already shows. |
| C4 | Append-only history and audit rows versus deleting items and projects. | **Deleting an item to trash keeps all rows. Purging after 30 days (and deleting a project) removes the item, its history, comments, work logs and attachments, but never audit rows. Audit rows keep IDs and keys only.** The runtime database role gets delete on item child tables only through the purge and project-delete code paths, with a test that it still can't touch audit rows. | "History is append-only" applies while an item exists. A purge is an approved end of life (2.10, 1.6) and is audited. Needs owner confirmation because it is the first place history rows are removed. |
| C5 | "Across SBUs" in the Roadmap title has no approved feature behind moving a project to another SBU. | **Don't build it. Items move between projects, including across SBUs, as 2.8 says.** If you want project-to-SBU moves, say so and it becomes a decision first. | `CLAUDE.md`: build only approved features. |
| C6 | Moving an item across projects can break sprint, board, version, component, epic and permission context. | **See D13 for what moves and what is cleared. The move runs as one transaction and refuses when the mover lacks permission in either project.** No conflict with `README.md`. | 2.8 requires a list of unused fields before confirming. |

## Decisions for the owner

### Archiving and deleting projects (1.6)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Who archives and restores? | **`project.administer` holders, and SBU admins who already hold it. New permission codes `project.archive` are not added.** Both are audited and notify the project lead. | Existing permission already covers settings; fewer codes. |
| D2 | What does archived mean? | **`projects.archived_at` set. Every change command refuses with one clear message: items, comments, work logs, sprints, boards, workflows, fields, releases, roles, attachments, bulk edit. Reads, search, filters and reports still work. Live streams stay open.** | README rule 4. |
| D3 | Where is an archived project hidden? | **From pickers (create item, move, share, filters' project field defaults), Home's "My projects" and the SBU's default project list. A "Show archived" toggle on the project list and `/projects/<key>` still work for people who could browse it.** | 1.6. Hidden from pickers, not from people who need history. |
| D4 | Open sprint or running jobs when archiving? | **Refused while a sprint is active or a bulk job or import runs, with the reason named. Releases don't block.** | Avoids a half-finished sprint frozen forever. |
| D5 | Who deletes permanently? | **Only an organization admin, only an archived project, by typing its key, through a batched background job (C3). Idempotent and resumable. The audit keeps project ID and key.** | 1.6 and README rule 7. |
| D6 | Restore? | **Yes, by the same people as D1, until the project is deleted.** | Archive is a safe first step. |

### Key change (1.7)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D7 | Who and how? | **`project.administer`. New `project_key_history` table (old key, project, changed at). Item keys (`OLD-7`) resolve to `NEW-7` for every address and live link. The old key can't be taken by a new project or a rename while the project exists. New key follows the existing 2 to 10 capital letters rule.** | 1.7, README section 4. |
| D8 | What about text that mentions old keys? | **Stored text isn't rewritten. Item links use IDs. Typed keys in the filter language and quick find also resolve through the history.** | Rewriting content is risky and unnecessary. |

### Clone (2.7)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D9 | What is copied? | **Summary (prefixed "Clone of " only if the owner wants it; recommended: no prefix, the user edits it in the form), description, type, priority, labels, components, fix versions, custom field values, estimate, and optionally subtasks and links. Not copied: comments, history, work logs, attachments, status (starts in the workflow's initial status), assignee (kept), reporter (the person cloning), sprint, rank (new, at the end), restriction (kept if the cloner may restrict, otherwise the clone is not restricted and a message says so).** | 2.7. Attachments are a choice made explicit here. |
| D10 | Clone links and the "clones" link? | **The clone gets a "clones / is cloned from" link to the original when the cloner can view it. Optional links copy only those to items the cloner can view.** | 2.6, ITEMS-001. |
| D11 | Cloning across projects? | **Clone into the same project or another where the person has `items.create`. Fields the target doesn't use are listed as in D13.** | Natural, shares the move rules. |
| D12 | Many subtasks? | **Up to 200 subtasks in the request; more runs as a background job.** | README rule 7 thresholds, kept small. |

### Move (2.8)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | What happens to the item? | **It gets the next number in the target project, and the old key redirects (C1). It keeps its ID, history (a "Moved from OLD-7" row is added), comments, work logs and attachments. Cleared or mapped: status (mapped by name, else the target's initial status, shown in the preview), sprint (cleared), board rank (new), components, versions and custom fields the target lacks (listed, then dropped on confirm, kept in history), epic and parent (kept only inside the same project, otherwise cleared and listed), assignee kept only if the person can be assigned there, restrictions kept. Subtasks move with their parent.** | 2.8 asks for the list of lost fields before confirming. |
| D14 | Who may move? | **`items.edit` in the source and `items.create` in the target, plus `project.browse` on both. Neither project may be archived.** | No new code. Checks permissions, not roles. |
| D15 | Retry and speed? | **Takes an idempotency key (README rule 5). One transaction. Items with more than 200 subtasks are refused with a message.** | README. |
| D16 | Live updates and notifications? | **Live events (IDs only, after commit) for both projects. Watchers and the assignee get an outbox notification naming only the new key when they can view it.** | Rules. |
| D17 | Bulk move? | **Not in this phase. Bulk edit stays as is.** | Out of the approved list. |

### Trash and delete (2.10)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D18 | What does delete do? | **Needs `items.delete` and a confirmation naming the key and its subtask count. Sets `work_items.deleted_at` and `deleted_by`. The item and its subtasks vanish from every read path, board, backlog, search, counts and reports, exactly like a missing item (same response).** | 2.10, README. |
| D19 | The project trash screen? | **`/projects/<key>/trash`, for holders of `items.delete`: key, summary, who deleted and when, days left, Restore. Restore is allowed to the same people and puts the item back with its old key and status. Summaries of trashed items are visible only on this screen.** | 2.10. |
| D20 | Purge? | **A scheduled job in the web process permanently removes items trashed 30 days ago, in batches, deleting stored objects through the file release path. Each purge is audited as a count per project, never content. The 30 days are a constant, not a setting.** | README names "trash purge". |
| D21 | Links and epics pointing at a trashed item? | **Hidden in links, epic fields and timelines like an inaccessible item; restored with the item.** | ITEMS-001 style. |
| D22 | Deleting a subtask or an epic with children? | **Deleting a parent also trashes its subtasks. An epic's children aren't deleted, just detached on purge, and shown with no epic while it is in trash.** | Keeps data safe. |

### Data, access, audit, performance

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D23 | Tables and columns? | **`projects`: `archived_at`, `archived_by_user_id` (both or neither). `work_items`: `deleted_at`, `deleted_by_user_id` (both or neither). New: `project_key_history` and `item_key_history` (old key, target ID, moved at; unique on old key per organization).** | D2, D7, D13, D18. |
| D24 | Audit events? | **`projects.archived`, `projects.restored`, `projects.deleted`, `projects.key-changed`, `items.moved`, `items.cloned`, `items.deleted`, `items.restored`, `items.purged`. Each names IDs and keys only, never summaries, descriptions or comments.** | Rule: no content in audit. |
| D25 | New packages? | **None.** | |
| D26 | Migration? | **One generated migration with a custom SQL part for the partial indexes on `deleted_at`, tested over Phase 17 data. No backfill.** | `CLAUDE.md`. |
| D27 | Performance? | **Measured in integration over a 5,000-item organization: move, clone with 50 subtasks and trash listing each within 1 second; every list adds the `deleted_at is null` filter without a slower plan (checked by `EXPLAIN`). Indexes are added only on evidence.** | Phase 16 and 17 practice. |

## Rules

- Every read path (list, board, backlog, search, filters, counts, reports, gadgets, notifications, live events, files, Home) excludes trashed items and archived-hidden places as stated, and joins the permission matrix.
- A hidden, trashed, purged and missing item give the same response, except on the trash screen for `items.delete` holders.
- A redirect never reveals anything to a reader who can't view the item (C1).
- Status changes still go through the transition command. A move's status mapping is a defined step inside the move command and is recorded in history.
- No summaries, descriptions, comments or file names in audit, logs, outbox, jobs or live events.
- Screens use the shared components and theme tokens, never raw colors.

## In scope

1. Archive, restore and permanent delete of projects (D1 to D6, C3).
2. Key change and redirects (D7, D8).
3. Clone (D9 to D12).
4. Move, with the preview of dropped fields (D13 to D17).
5. Item delete, trash screen, restore and purge job (D18 to D22, C4).
6. Migration, audit names, ADMIN-001 and ITEMS-001 notes (D23 to D26, C1, C2).

## Out of scope

Moving a project to another SBU (C5); bulk move, bulk clone and bulk delete; CSV import and export (Phase 19); audit viewer and retention settings (Phase 20); configurable trash period; item templates; anything from later phases, including placeholder tables.

## Tests

- **Unit:** archive refusal rules, key validation and redirect resolution, clone field selection, move preview (dropped fields, status mapping, parent rules), trash day counting.
- **Integration (real PostgreSQL):**
  - every change command refuses on an archived project with the same message, reads still work;
  - archive refused during an active sprint; restore;
  - project delete by an organization admin without item access, job resume, audit holds no content;
  - key change: old key resolves for a viewer, gives not found for a non-viewer and for a never-used key; the old key can't be reused;
  - clone: what is and isn't copied, links to hidden items not copied, restriction rule;
  - move: new key, redirect, history row, dropped fields listed and gone, subtasks move, mover lacking either permission refused, idempotent retry, live events for both projects;
  - delete, trash screen, restore, 30 day purge in batches, stored objects released, audit rows untouched;
  - archived and trashed items absent from every list, board, backlog, search, filter, count, report, gadget, notification, Home and live event;
  - performance (D27); upgrade over Phase 17 data.
- **Permission matrix:** archive, restore, delete project, key change, clone, move, trash, restore and the trash screen, for every existing actor, hidden and missing compared exactly.
- **No content where it mustn't be:** audit, outbox, jobs, live events and logs after the browser run.
- **Browser:** a user clones an item with subtasks; moves an item across SBUs and sees the dropped-fields list; an old key link redirects; deletes an item and restores it from trash; an admin archives a project (picker hides it, edits refused); an organization admin deletes it and never sees an item; axe on new screens in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 17 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No summaries, descriptions, comments, file names or secrets in audit, outbox, jobs, live events, logs or the repository
- [ ] No raw colors; new screens use shared components
- [x] ADMIN-001 and ITEMS-001 notes updated after approval
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 18? |
|---|---|
| Archived projects should refuse changes (Phase 14, 17) | Yes, D2 |
| Archived projects left out of Home (Phase 17 D6) | Yes, D3 |
| `next dev` timing near the 2-second live limit; stale `.next/dev` sign-in loop | No |
| "Count everything" at 550 ms (Phase 14) | No; Phase 21 |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-18-Completion-Report.md`, with the same sections as before.
