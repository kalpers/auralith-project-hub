# Phase 14 Completion Report

**Status: accepted by the owner on 2026-12-06 (`0a472be`, CI fix `d056174`, CI passed).**

## Summary

People can now find items with a filter language and full-text search, save and share filters, use them as board quick filters, open anything with Ctrl+K, and change many items at once (area 8, and 4.5's saved quick filters).

- **Filter language (8.1, D1 to D8).**
  - Conditions `field operator value` are joined by `and`, `or`, `not` and brackets, with an optional `order by`. Keywords work in any case. Limits: 2,000 characters, 50 conditions, 5 levels of brackets.
  - Fields: project, key, type, status, status category, resolution, priority, assignee, reporter, watcher, label, sprint, parent, epic, linked, restricted, estimate, due, start, created, updated, summary, description, comment, text, and custom fields by name in quotes.
  - Each field takes only its own operators, and the error says which. Values include `me`, `today`, `-7d`, `+2w`, `sprint = active` and `restricted = yes`.
  - A hand-written parser builds a typed tree, checked against one field table. It compiles to Drizzle `sql` with every value as a parameter. Names resolve to IDs only among what the reader can see, and the access filter always wraps the compiled condition.
  - Errors give a line, a column and what was expected, with "Did you mean ...?" for near misses. A project or item the reader can't view gives the same message as a missing one (C3).
  - Without `order by`, results sort by relevance when the filter searches text, otherwise by updated, newest first. The item key always breaks ties.
- **Full-text search (8.2, D9 to D13).**
  - `item_search_entries` holds one row per item and one per comment that isn't deleted:
    - the item row weights the summary A, the key and labels B, and the description C;
    - each comment row is weighted C.
  - Rows are written in the same transaction as the change: item creation, summary, description and label changes, and adding, editing or deleting a comment. `~` uses `websearch_to_tsquery`. Quick find matches word prefixes.
  - Organization settings has "Search language": English, which stems words and is the default, or exact words. A change queues a job that rebuilds every vector in batches, and is audited as `organization.search-language-changed` with the two language names.
  - A custom migration queues a `search.reindex` job per organization, which indexes existing items and comments 200 at a time. Until it finishes, the list says the search index is being built.
- **The list (8.3, 8.5, D14 to D19).**
  - `/search` has the filter as text or in a builder, a results list, the filter and columns in the address, and a Refresh button.
  - `/projects/KEY/items` is the same list fixed to the project, still updated live.
  - Columns: up to 20 from a Columns menu. The default is key, type, summary, status, priority, assignee and updated.
  - Clicking a header rewrites the `order by`.
  - Paging is 50 a page with numbered pages. The count includes only items the reader can view, and shows "10,000+" past 10,000.
  - Choosing a row opens a read-only side panel, full screen on phones. While it's open, the up and down arrows move between rows.
  - The builder shows conditions joined by `and`. Any other filter shows "Edit this filter as text".
- **Saved filters (8.4, D20 to D23, C4).**
  - Anyone signed in can save a filter, with its columns. Names are 1 to 100 characters and unique per owner, ignoring case. Each person can keep up to 200.
  - `/filters` lists My filters and Shared with me. `/filters/<id>` renames, shares, deletes or copies.
  - The owner shares with groups and SBUs they belong to and projects they can browse, up to 50 targets in all. Only new targets are checked, so a share the owner can no longer give stays until they remove it.
  - A shared filter runs under each reader's own access. When it names a project or item the reader can't view, they see its name, their results and "This filter refers to projects or items you can't view". The text isn't shown, and the filter can't be edited or copied (C4). Hidden names match nothing for that reader.
  - Anonymizing a person deletes their filters.
- **Board and backlog quick filters (4.5, D22).** On the board settings screen, a project admin picks up to 6 filters shared with the project. They show beside the built-in quick filters on the board and backlog, combined by `and`. A filter that stops being shared with the project drops off. One that can't run is disabled, and only the project's admins see its error.
- **Quick find (8.7, D24).**
  - Ctrl+K (Cmd+K) or the app bar's Search button opens a dialog. It shows:
    - an exact key the reader can view;
    - up to 5 items by summary words and prefixes;
    - up to 5 projects, each with its board;
    - up to 5 saved filters;
    - "Search for ...".
  - It works by keyboard alone, and screen readers hear the number of results.
- **Bulk edit (8.6, D25 to D31, C1, C5).**
  - Tick items on a page, or choose "Bulk edit all N" for every result up to 1,000. The selection is fixed when the job starts.
  - The changes are assignee, priority, labels added or removed, due date, start date, sprint, custom fields other than long text, and one transition. There can be up to 10 changes. Status and sprint need all items in one project.
  - An `items.bulk-edit` job changes 100 items per batch. Each item has its own savepoint and is rechecked with the requester's current access and the single-edit rules. Field changes are applied first and the transition last, through `applyTransition`.
  - History is written as the requester, with item notices off. The usual live events go out after commit.
  - The start is audited as `items.bulk-edit-started` with the count, the project IDs and the field names only.
  - `/bulk/<id>`, for the requester only, shows progress, refreshes every 2 seconds while the job runs, and offers Cancel. The result lists skipped items with reasons. Items the requester can no longer view are counted without keys. Each person can have one bulk edit running at a time.
  - When the job finishes, each watcher of a changed item and each new assignee gets one `bulk_changed` notice, if they can view at least one changed item. It reads "Ana changed 37 items in a bulk edit, including items you watch", or "..., assigning some to you". Its email follows the field-changes choice, or the assigned choice. Opening it shows the changed items the reader can view.

C1 to C6 and D1 to D36 were built as approved on 2026-12-05. ADMIN-001 now covers saved filters and bulk edits (C6). ITEMS-001 was reviewed for search and filters and kept (C3). Details decided while building, and the places where this differs from the plan, are listed under Architectural decisions.

## Adapted from the Knowledge Hub

| Knowledge Hub | Here | Changes |
|---|---|---|
| `src/modules/search/entries.ts` | Same path | Items and comments instead of pages, comments and files; key and labels at weight B; plain text from this product's rich text; the language setting and the reindex and rebuild jobs live here too |
| `search-rules.ts`, `language.ts` | `search-rules.ts` | The two languages, indexed text limits and word prefixes for quick find. There is no separate `language.ts` |
| Ranking and excerpts in `search.ts` | `src/modules/filters/compile.ts` | Only `websearch_to_tsquery` and `ts_rank`, inside the filter compiler. The plan named a `text-search.ts`; it wasn't needed. Quick find shows summaries, so there are no excerpts |
| Quick find dialog | `src/components/quick-find.tsx` | Items by key and words, projects, boards and saved filters; Phase 3's shared components and tokens; a native `<dialog>` |

New here: the filter language (`filter-language.ts`, `filter-fields.ts`, `compile.ts`, `filter-context.ts`), saved filters (`saved-filters.ts`, `saved-filter-rules.ts`, `permissions/filter-access.ts`), the list and its screens, and bulk edit (`workflows/bulk-edit.ts`).

Left out, as planned: results by kind, label pages, favorites, recent items and file names.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1, Versity S3 Gateway v1.11.0. No new packages (D36).

## Policies

- **Visibility (README 6, C3).**
  - Every list, count, page, sort, quick find result, board or backlog quick filter, bulk edit selection and bulk notice is limited by `visibleTo` or `itemFilter`, with the compiled filter inside.
  - Hidden and missing projects, items, saved filters and bulk jobs answer the same.
  - Rows passed to the list carry no hidden parent or epic IDs, nor the project and type IDs.
  - The list shows a parent's or epic's key only if the reader can view it.
- **Permissions (D32).**
  - No new permission codes.
  - Searching, quick find, saved filters and starting a bulk edit need a session.
  - Choosing quick filters needs `project.administer`.
  - Each bulk change needs its item's own permission: `items.assign` for the assignee, `items.transition` for a status, and `items.edit` for everything else.
  - The search language needs `organization.manage-settings`.
  - Validation runs after authorization, so a caller without access learns nothing about input shapes.
- **User text never becomes SQL.** Field names, operators and directions come from fixed tables. Values, words and names are parameters. Tests run `'; drop table work_items; --` through `~`, `=` and a quoted field name.
- **No content leaves (D33).** Filter text, search words and quick-find text are not logged or audited, and don't go into outbox events, job input or notices.
  - The bulk job's input holds only the changes: field names and IDs, labels, dates and custom values.
  - The `bulk_changed` notice stores the job ID and, for assignees, `assigned`.
  - Saved filter text is stored for its owner, and shown to others only under C4.
- **Transactions and jobs.**
  - Starting a bulk edit is one transaction: an idempotency key, a lock on the person, the one-at-a-time check, the item list and the audit row.
  - The job works in batches of 100 with a savepoint per item. Notices go through the outbox.
  - Rebuilding vectors for a language change, and indexing existing items, run as batched jobs.
- **Live events (D31).** Each changed item sends the usual IDs-only item event after its batch commits.

## Architectural decisions

- **Sprint changes in bulk need `items.edit`, not `sprints.manage` (D26).** That is the same rule the item screen and backlog use for moving one item into a sprint. `sprints.manage` covers creating, starting and completing sprints. The sprint's lock and capacity checks are the same as for a single move.
- **"Changed" means the item went through without a refusal.** An item whose values were already the ones chosen counts as changed, with no history.
- **Bulk notices last as long as their job,** 30 days, through the job runner's existing clean-up and a cascade. Other notices are kept 90 days.
- **"Bulk edit all" from a shared filter** sends the filter's ID rather than its text. The job then runs it as the list did, leniently for someone else's filter (C4), and the text stays hidden.
- **Builder values** are text boxes with suggestions, limited to what the reader can see: projects, statuses, types, priorities, resolutions, `me`, sprint states and dates. Typed names are checked by the server like any other filter.
- **Selection is per page,** plus "Bulk edit all N" for every result up to 1,000, rather than a selection kept across pages.
- **The quick filter choice** lives on the project's board settings screen, which already held the board's other settings.
- **The side panel** uses the item screen's loader, `getItem`, so it shows exactly what the item screen would.
- **`withSavepoint(tx, work)`** in `with-transaction.ts` is the one place a nested transaction is opened, because the `Transaction` type leaves out `transaction`.
- **`filterContext`** moved to `filters/filter-context.ts` to break an import cycle between saved filters and search.
- **`status category`** compiles to a status ID list worked out once per query, not a lookup per item. In the 100,000-item test this cut the typical filter from 905 ms to 263 ms.
- **The editor, columns menu and selection reset when the address changes,** so a sort header or page link never leaves stale text in the filter box.
- **The builder keeps its rows while it is open,** so a newly added condition that isn't filled in yet stays on screen. The filter text holds only complete conditions.
- **Job names** are `search.reindex`, `search.rebuild-vectors` and `items.bulk-edit`. The plan wrote `search-reindex` and `bulk-edit`, and these match the existing `domain.action` style.
- **The bulk notice's wording** is "changed N items in a bulk edit, including items you watch", because N counts every changed item the reader can view, not only the ones they watch.

## Migrations

| Migration | Contents |
|---|---|
| `0023_search_filters_bulk_edit` | `item_search_entries`: organization, project, item, comment (null for the item's own row), title, labels, body, `tsvector`, updated at; unique per item row and per comment; GIN index. `saved_filters`: organization, owner, name (trimmed, 1 to 100), query (up to 2,000), columns (an array of at most 20), version; name unique per owner, ignoring case. `saved_filter_shares`: exactly one of group, SBU or project, unique per target, cascading with the filter. `project_quick_filters`: project, filter, position 0 to 5, cascading with the filter. `bulk_edit_items`: job, item, position, outcome (`pending`, `changed`, `skipped`), a reason only when skipped, cascading with the job. `organizations.search_language`, `english` or `simple`, `english` by default. `notifications.bulk_job_id` and the `bulk_changed` kind, with the target and fields checks extended. Generated. |
| `0024_queue_search_reindex` | One `search.reindex` job per organization (D13). Custom SQL from `drizzle-kit generate --custom`. |

Reviewed and applied to the development and test databases. `phase-14-upgrade.test.ts` applies them over Phase 13 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed (532 packages). It reports the 4 moderate findings in the `esbuild` chain of development tools that DEV-001 already covers |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities (the first attempt failed with a network reset; the retry passed) |
| Licenses of everything installed for production | Unchanged from Phase 13: no packages added or updated (D36) |
| `npm run test:unit` | 681 passed (36 files), after `npm ci` |
| `npm run test:integration` | **3,706 passed**, 1 skipped, none failed (38 files), after the last change |
| `npm run test:e2e` with `CI=1` against the production build | **104 passed** (13 specs), none flaky, after the last source change |
| `npm run test:e2e` against `next dev` | 86 passed, 3 failed, 15 did not run (the rest of the three serial files that failed). The failures are the carried-over 2-second live checks: Phase 5's two browsers on one item, Phase 10's field removal and Phase 11's live attach. All 6 search tests passed. Every one of these checks passed against the production build. A rerun of just those three files hit the cold-server sign-in loop (see Remaining issues), so it showed nothing |
| `db:generate` | No changes; both migrations reviewed |
| Permission matrix | The item matrix passed (2,592 tests), with the search, quick find, saved filters, quick filters and bulk edit read paths added. The organization matrix adds the search-language setting as an admin-only operation (8 more tests). Both are in the full run above |
| Screens and access | Five new pages: `/search`, `/filters`, `/filters/[id]`, `/bulk/new` and `/bulk/[id]`. All need sign-in and show only what the reader can view. They were added to `accounts.spec.ts`'s page list and to `look-and-feel.spec.ts`'s screens and phone list, along with quick find. All pass |
| Text in audit, outbox, jobs and notices | After the production-build browser run: 122 audit rows, 77 outbox rows, 4 job rows and 17 notifications. None held the run's summary, description or filter words ("tide", "gauge", "harbour", "batch item"). As a control, 127 item rows and 1 saved filter did. The integration test "no text in records" checks the same for its own filter text, descriptions and comments |
| Performance (D34) | 100,000 items in 20 projects, 50,000 comments, 1,000 restricted items, and a reader in 15 projects. Median of 3 runs: typical filter 263 ms, text search 353 ms, count of everything (capped at 10,000) 550 ms, quick find 82 ms. All under the 1-second target |
| Theme tokens | No new tokens or raw colors. The quick-find backdrop uses `backdrop:bg-black/40`, as the existing dialogs do |
| Atlassian names, icons, colors or copy | None in `src/`. The language is described in this product's own words, and the icons are Lucide's |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, and no Drizzle or `@/db` imports in `src/components`. Server actions only call modules |
| Secrets | None in the changed and new files |
| CI | First run failed one axe check in `comments-time.spec.ts` (target size, on the log work form). See "CI fix" below |

### Integration runs

- **First run of the matrix additions:** 1 failure, the coverage test, which listed new helpers without their own check. Fixed by checking the new operations and listing the helpers that only run inside checked commands. The item matrix then passed: 2,592 tests.
- **First run of `search-filters-bulk.test.ts`:** 2 of 18 failed, both mistakes in the test. A group belonging to an SBU counts only for that SBU's members, which is the existing rule. The quick filter settings return IDs, not objects.
- **First runs of `phase-14-upgrade.test.ts`:** sample data mistakes: the labels table has no organization column, and a deleted comment needs who deleted it.
- **Full run after the browser fixes:** 3,698 passed, 1 skipped, none failed (38 files).
- **Final run, with the search-language row added to the organization matrix:** 3,706 passed, 1 skipped, none failed (38 files).

The skipped test is the real-ClamAV check, which runs only with `CLAMAV_HOST` (Phase 11).

### CI fix

- **What failed:** the first CI run failed `comments-time.spec.ts`'s accessibility check on the log work form with "target-size". Every other test passed.
- **Cause:**
  - The app bar stays on top while the page scrolls. Phase 14 put the quick find button in it.
  - To fill in the form, the test scrolls the page. With the wider DejaVu Sans font on GitHub's Ubuntu runner, the item's "Edit start date" button ended up partly under the app bar, just below quick find. axe counts a target covered by another target as too small: 32 by 11 px visible.
  - Before Phase 14 that part of the bar held no control. On Windows the layout is shorter, so the button never sits under the bar.
- **Reproduced:**
  - The failure was reproduced in `mcr.microsoft.com/playwright:v1.65.1-noble` with DejaVu Sans installed. It failed on every run.
  - The same image without DejaVu, whose `system-ui` font is WenQuanYi Zen Hei, passed four runs.
- **Fix:** the axe helper in each of the nine browser specs that has one now scrolls to the top, checks, then scrolls back. Scrolling back matters because lazy images load only in view.
  - The check now sees the page at rest. It no longer depends on where earlier steps left the scroll position.
  - An overlap that exists on the page at rest is still found.
  - No product code changed.
- **After the fix, full suite in that Linux image with DejaVu:**
  - 96 passed, including every accessibility check.
  - 1 failed, with 7 not run after it in the same serial file: `attachments.spec.ts`'s pasted image, which must show to the other browser within 2 seconds.
  - That test fails the same way in this container with the unchanged spec file, and it passed in CI. The container reaches the database on the Windows host through a proxy and took 10 minutes, against CI's 6.

## Tests executed

- **Unit (new):**
  - `filter-language.test.ts`: parsing, precedence, every operator, lists, empty checks, case, quoting and escapes, `order by`, errors with positions, limits, line and column, formatting back, header sorting, builder shape and near-miss suggestions.
  - `filter-fields.test.ts`: dates and relative days, value kinds, wrong operators and values, standard versus quoted custom names, long text, sortable fields, relevance detection, columns.
  - `saved-filter-rules.test.ts`: names, bulk change validation and order, labels added and removed, field names for the audit.
  - `search-rules.test.ts`: languages, indexed text, words of rich text, prefixes for quick find.
  - `notification-text.test.ts`: the bulk notice's wording.
- **Unit (changed):** `board-rules.test.ts` and `sprint-rules.test.ts` expect the saved quick filters in board and backlog views.
- **Integration, `search-filters-bulk.test.ts` (new, 18 tests):**
  - **Full text:** finds summaries, descriptions, labels and comments, stemmed, with summary matches first. A deleted comment drops out. Quick find by key and by word prefixes, and nothing for someone who can't view the item. The language change queues a rebuild, is audited, finds only exact words, and finds stemmed words again when changed back.
  - **Filters:** hostile text is only ever a value; fields combined with `and`, `or` and `not`; dates; sorting both ways. A hidden project or parent gives the same message as a missing one. Totals count only viewable items.
  - **Saved filters:** names unique ignoring case; the 200 limit; mistakes refused; version conflicts; another person's filter not found. Sharing only with groups and SBUs the owner belongs to and projects they can browse. A reader who can't view a project the filter names sees no text, gets no results from it, and can't copy it; others can copy it. Someone else's filter runs leniently. Anonymizing deletes filters.
  - **Quick filters:** only filters shared with the project, set only by admins, dropped when unshared.
  - **Bulk edit:** priority and labels on three items. The one in a project where the requester is a viewer is skipped as "not allowed". A repeated request returns the same job; a second running job is refused; another person gets "not found". History rows are written as the requester, and the version goes up. Watchers get one `bulk_changed` notice and no per-item notices; the requester gets none. "See the changed items" lists them. "Bulk edit all" through a filter with a transition. Losing access between start and run gives a hidden skip, counted without its key. Bad changes, a mistake in the text, items the person can't view, two projects with a transition, and signed-out callers are refused. A waiting job is cancelled and changes nothing.
  - **No text in records:** filter text, descriptions and comments never appear in audit rows, outbox events, jobs or notices from the run.
- **Integration, `search-performance.test.ts` (new):** D34's measurements above, in a database of their own.
- **Upgrade (`phase-14-upgrade.test.ts`, new):** Phase 13 migrations and data, then Phase 14.
  - Items and comments are unchanged, the language is English, one reindex job is queued and the new tables start empty.
  - The job indexes items, labels, descriptions and comments but not deleted comments, and a second run changes nothing.
  - Each new check refuses what it should.
- **Permission matrices:** see Validation results. The seed test's table list includes the five new tables.
- **Browser (`search.spec.ts`, new, 6 tests):**
  - A reader finds a story with the filter language, then with the builder by adding "type = Story". A mistake shows its line and column.
  - Sorting by Summary both ways, 3 pages for 120 items, adding the Labels column, and the side panel moving with the arrow keys.
  - Saving "Tide work", sharing it with the project, and another member opening it: they see the story and not the restricted item.
  - An admin adds it as a quick filter, and the backlog narrows to it.
  - Ctrl+K opens an item by key and by words, and someone who can't view the restricted item doesn't find it.
  - A bulk edit of every "batch" item, 121 across two projects: 120 changed and 1 skipped as not allowed, the report, "See the changed items", and the watcher's single notice.
  - axe passes on each screen along the way.
  - The test web server has no worker, so `tests/helpers/run-bulk-edits.ts` runs waiting bulk edits and makes notices as the worker would. `tests/helpers/search-fixtures.ts` adds the items and builds the index.
- **Older browser specs updated:** `accounts` lists the five new pages. `look-and-feel` checks them in light and dark mode and at 320 px, plus quick find open with results; its fixture now has a shared filter and a finished bulk edit.

## Not tested

- The worker's loops for the reindex, rebuild and bulk edit jobs. Tests call the same job kinds through `runJobs`.
- Real SMTP for `bulk_changed` emails. The email choice per kind is covered by the rules, as in Phase 13.
- A bulk edit large enough to need cancelling while it runs between batches. Cancelling a waiting job is tested, and the job runner's cancel between batches was tested in Phase 1.
- Searching with the `simple` language through the browser. Integration covers it.

## Remaining issues

- **`next dev` sign-in loop.** It appeared again this phase after source edits, and was cleared by deleting `.next/dev`. A single run of three specs on a cold `next dev` also looped at sign-in. The full suite and the production build don't.
- **Count of everything at 550 ms.** It is within the target, but it is the slowest case: counting up to 10,000 visible items and sorting by priority. It may matter at Phase 21's load test.
- **Names in the plan.** `text-search.ts` and `language.ts` weren't needed; the job names follow `domain.action`; sprint changes in bulk use `items.edit` (see Architectural decisions).
- Carried over: the 2-second live checks on `next dev`, the backlog's "Open the full form" not carrying the sprint, and archived projects, which don't exist yet.

## Files

**New:**
- **Schema and migrations:** `src/db/schema/filters.ts`, `src/db/schema/search.ts`; `0023_search_filters_bulk_edit.sql`, `0024_queue_search_reindex.sql` and their snapshots.
- **Modules:** `src/modules/filters/` (`filter-language.ts`, `filter-fields.ts`, `compile.ts`, `filter-context.ts`, `saved-filters.ts`, `saved-filter-rules.ts`), `src/modules/search/` (`entries.ts`, `item-search.ts`, `search-rules.ts`), `src/modules/permissions/filter-access.ts`, `src/workflows/bulk-edit.ts`.
- **Pages and components:** `src/app/search/` (`page.tsx`, `actions.ts`), `src/app/filters/` (list and details), `src/app/bulk/` (`new` and `[id]`), `src/components/search/` (`search-screen.tsx`, `filter-editor.tsx`, `results-list.tsx`, `columns-menu.tsx`, `refresh-button.tsx`), `src/components/quick-find.tsx`, `bulk-edit-form.tsx`, `saved-quick-filters.tsx`, `auto-refresh.tsx`, `src/http/search-address.ts`.
- **Tests:** the unit tests above, `tests/integration/search/search-filters-bulk.test.ts`, `search-performance.test.ts`, `phase-14-upgrade.test.ts`, `tests/e2e/search.spec.ts`, `tests/helpers/search-fixtures.ts`, `tests/helpers/run-bulk-edits.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Schema:** organizations (search language), notifications (bulk job and kind), the schema index, the migration journal, audit event definitions.
- **Modules:** work items, history, comments and custom field values (search entries and bulk edit's shared helpers), the transition command (`applyTransition` with notices off), boards and sprints (saved quick filters), board and sprint rules, notifications (the bulk kind, its announcer, text, email choice and visibility), organization settings and users (anonymizing), the job kinds, `with-transaction.ts`.
- **Pages:** the app bar (quick find), the project Items screen, board settings (quick filters), board and backlog views and actions, Organization settings and admin actions, `page-data.ts`, the submit button (`disabled`).
- **Tests:** both permission matrices, the seed test, `accounts.spec.ts`, `look-and-feel.spec.ts` and `look-accounts.ts`.
- **Docs:** `accepted-risks.md` (ADMIN-001 for C6; ITEMS-001 reviewed for C3, with its trigger now exports).

`git status` lists them all.
