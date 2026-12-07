# Phase 15 Completion Report

**Status: accepted by the owner on 2026-12-06 (`6b72104`, CI fix `bfe3cd8`, CI passed).**

## Summary

Projects now have components and versions, items carry them, and a version can be released with its unfinished items moved on (areas 1.5 and 13). The plan was approved as recommended on 2026-12-06 (C1 to C5, D1 to D31). The backlog's "Open the full form" sprint fix stayed out, as agreed.

- **Components (1.5, D1 to D5).**
  - A project's named parts, each with a name (1 to 100 characters, unique per project ignoring case), a plain-text description (up to 1,000) and an optional default assignee. Up to 200 per project.
  - People with `project.administer` create, edit and delete them. Everyone who can browse the project sees them.
  - The default assignee must hold `items.be-assigned` in the project. A new item created without an assignee goes to the default assignee of its first component by name whose person can still be assigned. This happens only at creation. The components screen shows "Can't be assigned" when the person has lost that.
  - A component can be deleted only when no item uses it. The screen shows how many items the reader can see with it and links to a search for them. Deleted rows are kept, so history still names them, with "(deleted)".
- **Versions (13.1, 13.5, D6 to D9).**
  - `project_versions`: name, description, optional start and release dates (release on or after start), state `unreleased`, `released` or `archived`, and the time released. Up to 500 per project.
  - Ordered by release date (undated last), then start date, then name. An unreleased version past its release date, in the organization's time zone, shows "Overdue".
  - `releases.manage` creates, edits, releases, unreleases, archives, unarchives and deletes them. Only released versions can be archived. Unarchive returns a version to released. Delete works only when no item uses it.
- **On items (2.3, 13.2, D10 to D13, D19).**
  - Any item may have up to 20 components. Epics and standard items may have up to 20 fix versions and 20 affects versions. Subtasks have none of their own: they show their parent's, marked "From its parent", and filters match them through the parent.
  - The item's Details panel and the create form have the three fields. Archived versions can't be newly chosen and drop out of the pickers, but stay on the items that have them, marked "(archived)".
  - Changes go through the item field command, with version conflicts, history (ID lists shown by current name) and the usual watcher notices.
  - Another project's components and versions, and deleted ones, are refused.
- **Releasing (13.3, D14, D15, C2).**
  - `src/workflows/release-version.ts` releases with the version's `version` and an idempotency key. The form asks for the release date (the planned one, or today if that has passed). When there are unfinished items the reader can see, it also asks whether to move them to an unreleased version or leave them.
  - The version is released at once. If the unfinished items are to move, a `versions.move-unfinished` job moves every unfinished item, hidden ones included, 100 per batch in one transaction each. It writes history as the releaser and sends item events.
  - While the move runs, the version screen says so, with the count the reader can see still to move. The version being moved into can't be archived or deleted until the move ends.
- **Progress and release notes (13.4, D16, D17).** Each version shows a bar and counts by status category over the reader's viewable items with it as a fix version. Release notes list the viewable finished items by type, with "Copy as text".
- **Screens (D18).**
  - The project sidebar gains Releases and Components for everyone, in every template.
  - `/projects/KEY/releases` shows Unreleased, Released and Archived sections, with Archived collapsed.
  - `/projects/KEY/releases/<id>` shows the details, progress, items (50 a page, with "Open in search"), release notes and the person's actions.
  - `/projects/KEY/components` lists the components, with management for administrators.
- **Search and bulk edit (D21 to D24).**
  - The filter language gains `component`, `fix version` and `affects version`, with `=`, `!=`, `in`, `not in`, `is empty` and `is not empty`. Versions also take `released` (which includes archived) and `unreleased`.
  - The three are list columns but not sortable. The list's side panel shows them, and the builder suggests the reader's viewable components and versions.
  - Bulk edit can add and remove each of the three. These changes need all items in one project. Subtasks are skipped for version changes with the reason "Subtasks follow their parent's versions".

## Adapted from the Knowledge Hub

Nothing. The Knowledge Hub has no releases or components; everything in this phase is new.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1, Versity S3 Gateway v1.11.0. No new packages (D31).

## Policies

- **Visibility (README 6, C5).**
  - Every new read limits items to what the reader can view: version progress, the version's item list and pages, release notes, the version list's progress, component item counts, the three filters, and the columns and side panel.
  - The version screen's "unfinished" count is the reader's own. The move itself takes hidden items too, and the screen says so without a number (C2).
  - A version in a project the reader can't browse, a version from another project at this address, and a missing one all answer "not found".
- **Permissions (D2, D8, D25).** No new codes. `releases.manage` covers versions and releasing. `project.administer` covers components. `items.edit` covers an item's three fields. The checks are on permissions, never role names.
- **No names leave.** Audit rows for `versions.released`, `.unreleased`, `.archived`, `.unarchived`, `.deleted` and `components.deleted` carry IDs only. `versions.released` adds the target version's ID and the job's ID. The move job's input is three IDs. Names and descriptions are not logged. The integration test checks a version's audit rows don't contain its name.
- **Transactions and jobs.** Every command is one transaction with no network calls inside. Releasing locks the version, then the target. Moving more than a few items runs as the batched job.
- **Live events (D26).** New project events `versions` and `components`, IDs only and sent after commit, refresh the open release and component screens. The move job sends an item event per moved item and a project event at the end, each rechecked for access before delivery.
- **History stays append-only.** Item list changes add history rows; nothing is rewritten.

## Architectural decisions

- **History field names are `components`, `fixVersions` and `affectsVersions`.** The plan wrote `fix-versions` and `affects-versions`. These match the item's editable field names, which the history check and the item screen already share.
- **Creation writes history for the three lists** when they're set, as it does for labels. The plan didn't say.
- **The move job doesn't recheck the releaser's access per item.** It follows the workflow status-move job (Phase 6): releasing is the authorized act, and the job only finishes it. Each batch rechecks that the item is still unfinished and still in the version.
- **The release form disappears once the version is released.** The page then shows the Released badge and, if a move is running, the moving notice, which say what happened. The success message would have vanished with the form anyway.
- **The version filters use `item IN (subquery)`, not `EXISTS`.** A subtask's versions come from its parent, so the item to match is worked out for each row. With `EXISTS`, PostgreSQL searched the version's links again for every row: 3.4 s for a 5,000-item version. With the version's items gathered once, the filter took 149 ms.
- **Release commands run as server form actions** in `src/app/projects/release-actions.ts`, with refusals turned into messages, as the sprint actions do.
- **Releasing an already-released version is refused as a state change** ("The version's state changed elsewhere"), the same as a stale unrelease or archive.

## Migrations

| Migration | Contents |
|---|---|
| `0025_releases_components` | `project_components` (name and description checks, unique lowercase name per project while not deleted, soft delete, `version`), `project_versions` (the same, plus state, the dates check, and released time present exactly when not unreleased), `work_item_components` and `work_item_versions` (composite primary keys, kind `fix` or `affects`, indexes by component and by version and kind). The history field check gains the three fields; the bulk skip reason check gains `subtask-versions`. Generated. |

Reviewed and applied to the development and test databases. `phase-15-upgrade.test.ts` applies it over Phase 14 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; the three new routes are listed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Licenses | Unchanged: no packages added or updated (D31) |
| `npm run test:unit` | **702 passed** (37 files) |
| `npm run test:integration` | **3,896 passed**, 1 skipped, none failed (41 files), after the last change. See "Integration runs" |
| `npm run test:e2e` against `next dev` | Full suite: 90 passed, 4 failed, 15 did not run (the rest of the serial files that failed). Three failures are the carried-over 2-second live checks (Phase 5's two browsers on one item, Phase 10's field removal, Phase 11's live attach). The fourth was `releases.spec.ts`'s archive test: the Archived section is collapsed, and the test hadn't opened it or waited for the archive. After fixing the test, a rerun of those four files: 11 passed, the same 3 live checks failed, 15 did not run. All of these passed against the production build |
| `npm run test:e2e` with `CI=1` against the production build | Full suite, after the last source change: **108 passed, 1 failed** (109 tests, 14 specs). The failure was Phase 14's bulk edit notice in `search.spec.ts` (see "CI fix"). A rerun of `search.spec.ts` and `releases.spec.ts`: 11 passed |
| `db:generate` | No changes; the migration reviewed |
| Permission matrix | The item matrix covers every exported operation of the two release modules, for all 15 kinds of actor, and adds a "Phase 15 release reads" check for each reader: version progress, items, the version list, component counts and both filters include the restricted item only for people in it. A version in a hidden project answers like a missing one. It passed with 2,765 tests |
| Screens and access | Three new pages: `/projects/[key]/releases`, `/projects/[key]/releases/[versionId]` and `/projects/[key]/components`. All need sign-in and a project the reader can browse. Added to `accounts.spec.ts`'s page list and to `look-and-feel.spec.ts`'s screens and phone list; all pass axe in light and dark mode and reflow at 320 px |
| Text in audit, outbox, jobs and notices | After the production-build browser run: 10 audit rows, 4 outbox rows, 3 job rows and 4 notifications. None held the run's version, component or item words ("harbour", "ferry", "tide", "public site"). As a control, the 2 version rows and 4 item rows did. The integration test checks a version's audit rows for its name |
| Performance (D28) | A version with 5,000 items, 50 of them restricted, read by a project member. Median of 3 runs: open the version (progress, page 50, release notes) 329 ms, list versions 125 ms, filter by version 149 ms, filter by state 137 ms. All under 1 second |
| Theme tokens | No new tokens or raw colors. The progress bar uses `bg-success`, `bg-info` and `bg-hover` |
| Atlassian names, icons, colors or copy | None. Icons are Lucide's `Package` and `Blocks`; the wording is this product's own |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, and no Drizzle in components. Actions only call modules |
| Secrets | None in the changed and new files |
| CI | First run failed `search.spec.ts`'s bulk edit notice (108 passed, 1 failed). See "CI fix" below. **Passed after the fix**, as reported by the owner on 2026-12-06 |

### CI fix: the bulk edit notice race

- **What failed:** after the push, CI failed `search.spec.ts`'s bulk edit test. The watcher's notice wasn't on their notifications page. It had also failed once locally against the production build, and passed on a rerun. Every other test passed.
- **Cause:** the test web server runs the background worker, which polls every 5 seconds, although the helper scripts' comments said it doesn't. When the worker claimed the bulk job first, `run-bulk-edits.ts` found nothing to run and delivered notices straight away, before the job had written its notice event. The page then showed "Finished", and the notifications page was read before anything delivered the notice. This came from Phase 14; Phase 15 didn't change it.
- **Fix, in test helpers only:** `settleBackgroundWork(kinds)` in `tests/helpers/notifications.ts` runs waiting jobs of those kinds and delivers notices. It repeats until no such job is queued or running and no notice event is waiting, or fails after 60 seconds. `run-bulk-edits.ts`, `run-release-moves.ts` and `deliver-notices.ts` use it, and the comments in them and in three specs now say the worker runs. No product code changed.
- **After the fix, against the production build:** `search.spec.ts`, `notifications.spec.ts` and `releases.spec.ts` together, 21 passed; then `search.spec.ts` alone twice, 6 passed each time.

### Integration runs

- **First run of the new release tests:** all 14 passed.
- **Item matrix:** first run failed only its coverage check, which needed the two release modules listed. `ReleaseRefusedError`, `requireVersion` and `runningMove` are listed as helpers that run inside checked commands.
- **First runs of the upgrade test:** mistakes in its sample data: the organization must exist before the seeding migrations, history rows need the project, a finished job needs its finish time, and a state check also tripped the released-time check.
- **First run of the live test:** three streams for one person hit the hub's per-session limit after the earlier tests' streams, so it now uses a fresh reader. An item screen also gets the project refresh, which the test now allows.
- **First run of the performance test:** the version filter took 3.4 s. Fixed in the compiler (see Architectural decisions).
- **First full run:** 3,895 passed and 1 failed: the seed test's table list needed the four new tables.
- **Second full run:** 3,896 passed, 1 skipped, but Vitest exited with code 1 for an unhandled error that the output filter hid.
- **Third full run, saved in full:** 3,896 passed, 1 skipped, no unhandled errors. The second run's error didn't happen again, so its cause isn't known.

The skipped test is the real-ClamAV check, which runs only with `CLAMAV_HOST` (Phase 11).

## Tests executed

- **Unit:**
  - `release-rules.test.ts` (new): names, descriptions and dates; the state steps; which versions can be chosen; Overdue; ordering; the default assignee rule; ID lists; bulk add and remove; progress; release notes grouping and text; the search text with quoting.
  - Changed: `filter-language.test.ts` (the two-word fields, and `"fix"` still a custom field), `filter-fields.test.ts` (values, states, columns not sortable, refusing to sort by version), `saved-filter-rules.test.ts` (the six bulk changes, overlap and bad IDs), `item-rules.test.ts` (ID lists compared as sets).
- **Integration, `tests/integration/releases/releases.test.ts` (new, 14 tests):**
  - **Components:** managed only by administrators; names unique ignoring case per project; strangers get not found; the default assignee must be assignable; stale versions conflict. Default assignee at creation by first component name; a chosen assignee wins; later changes never reassign. Deleting is refused while in use, then works, is audited, history shows "(deleted)", and the name is free again.
  - **Versions:** `releases.manage` only; order; bad dates; editing. Archive only once released, unarchive, unrelease clears the release time; audit rows without names. Archived versions can't be chosen; in-use versions can't be deleted; a deleted version is not found. Another project's versions and components are refused, and viewers can't edit. Subtasks can't have their own versions and show and match their parent's.
  - **Progress and notes:** count only viewable items for each reader, notes leave out hidden items, and other projects' and strangers' reads are not found.
  - **Releasing:** a move takes unfinished items, hidden ones too, and leaves finished ones. Moving into itself is refused, a non-manager is refused, and a retry with the same key gives the same answer. The target shows the move and can't be deleted until the job ends. History is written. Leaving queues no job, and a second release is refused.
  - **Filters:** by component, name, `released`, `unreleased`, `is empty`, `!=` and affects version; the columns; a stranger gets an error, not a result.
  - **Bulk edit:** add a component and a fix version across a parent and its subtask. The subtask is skipped as "subtask-versions" and left unchanged. Options list the project's components and versions. Two projects are refused.
- **Integration, `release-performance.test.ts` (new):** D28's measurements above, in the shared test database.
- **Upgrade (`phase-15-upgrade.test.ts`, new):** Phase 14 migrations and data, then Phase 15. Items, history and bulk rows are unchanged, and the new tables start empty. The widened checks take the new values and refuse others. Every new check, unique index, key and foreign key refuses what it should, and a deleted version's name can be reused.
- **Live updates:** creating versions and components refreshes a reader's project screens. A release with a move sends the moved item's event to a reader who can see it and nothing about a hidden one.
- **Permission matrix and seed test:** see Validation results.
- **Browser (`releases.spec.ts`, new, 5 tests):**
  - An administrator adds a component with Cara as default assignee; a member sees it but can't change it.
  - A release manager plans two versions, shown in date order.
  - A member creates two items with the component and a fix version. They go to Cara. The affects version changes on the item screen, and search finds them by version.
  - The manager opens the version (progress, items, Copy as text), releases it moving the unfinished items, and the next version holds them. A member sees no release controls.
  - Archiving moves the version to Archived and out of the create form's choices.
  - axe passes on each new screen. `tests/helpers/run-release-moves.ts` runs waiting moves and waits for any the web process's worker took first.
- **Older browser specs updated:** `accounts` lists the three pages. `look-and-feel` checks them in both modes and at 320 px; its fixture has a version and a component on the first item.

## Not tested

- The worker's own loop for the move job. Tests run the same job kind through `runJobs`.
- A move job failing partway and being run again. Each batch is its own transaction and rechecks its items, the same as Phase 6's status move, which was tested then.
- "Copy as text" writing to the clipboard in the browser. The text it copies is unit tested, and the button is shown.
- Real SMTP for notices from item field changes. Field-change notices are unchanged from Phase 13.

## Remaining issues

- **`next dev` sign-in loop.** It appeared again on alternate single-spec runs and cleared after deleting `.next/dev`, as in Phase 14.
- **One unexplained unhandled error** in one of three full integration runs (see Integration runs). All tests passed in that run, and the next full run was clean.
- **Release success message.** The form disappears on success, so the person sees the new state rather than a message (see Architectural decisions). Say if you'd prefer a notice that stays.
- Carried over: the 2-second live checks on `next dev`, the backlog's "Open the full form" not carrying the sprint, "count everything" at 550 ms, and archived projects, which don't exist yet.

## Files

**New:**
- **Schema and migration:** `src/db/schema/releases.ts`; `0025_releases_components.sql` and its snapshot.
- **Modules:** `src/modules/releases/` (`release-rules.ts`, `releases.ts`, `item-releases.ts`), `src/workflows/release-version.ts`.
- **Pages and components:** `src/app/projects/[key]/releases/page.tsx`, `src/app/projects/[key]/releases/[versionId]/page.tsx`, `src/app/projects/[key]/components/page.tsx`, `src/app/projects/release-actions.ts`, `src/components/release-forms.tsx`, `src/components/release-progress.tsx`.
- **Tests:** `release-rules.test.ts`, `tests/integration/releases/` (`releases.test.ts`, `release-performance.test.ts`), `phase-15-upgrade.test.ts`, `tests/e2e/releases.spec.ts`, `tests/helpers/run-release-moves.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Schema:** the schema index and migration journal; audit event definitions; live event kinds; job kinds.
- **Modules:** work items (create, read, field changes, history), item rules, notification field names, filter language, fields and compiler, item search (columns and builder options), saved filter rules (bulk changes), bulk edit.
- **Pages:** the item screen, create item form and page, item actions, item fields and history, the search screen, results list and filter editor, the bulk edit form and report, the project sidebar, `page-data.ts`.
- **Tests:** the four unit test files above, the item matrix, `tests/helpers/notifications.ts`, `run-bulk-edits.ts` and `deliver-notices.ts` (the CI fix), the comments in `search.spec.ts` and `notifications.spec.ts`, the seed test, the live hub test, `accounts.spec.ts`, `look-and-feel.spec.ts` and `look-accounts.ts`.
- **Docs:** `accepted-risks.md` (ADMIN-001 scope for C4).

`git status` lists them all.
