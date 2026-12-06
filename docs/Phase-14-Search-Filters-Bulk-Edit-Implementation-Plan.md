# Phase 14: Search, Filters and Bulk Edit Implementation Plan

**Status: approved by the owner as recommended, 2026-12-05 (C1 to C6 and D1 to D36).**

## Purpose

Add area 8:

- a filter builder and a text filter language that edit the same filter, compiled to parameterized SQL (8.1, `README.md` 7.11);
- full-text search over summaries, descriptions and comments, joined with field conditions (8.2);
- every result and count limited to items the reader can view (8.3);
- saved filters, private or shared with groups, SBUs or projects (8.4);
- a list view with chosen columns, sorting by any column and a side panel (8.5);
- bulk edit of up to 1,000 items as a background job that skips and reports what the person can't change (8.6);
- Ctrl+K quick find for items, projects, boards and filters (8.7).

It also settles what earlier phases left here: saved filters as board quick filters (4.5, Phase 7 C3), custom fields in filters and list columns (7.4, Phase 10), filtering by status, category, epic and link (Phases 6 and 9), notices for bulk edit (Phase 13 C5), and the ITEMS-001 review trigger.

Filter subscriptions by email are Later (area 8). CSV export of results is Phase 19 (17.1).

The Roadmap doesn't mark this phase "port". The Knowledge Hub's search (its Phase 11) solved full-text storage, ranking, the search language setting and quick find, so this plan adapts those pieces, listed under "Adapted from the Knowledge Hub". The filter language, saved filters, the list view and bulk edit are new.

## Starting state, checked 2026-12-05

- `main` at `53db4fa`. Phase 13 accepted; the only change in the working tree is the owner's acceptance line in its report. Migrations `0000` to `0022`.
- No search, filters, saved filters, bulk edit or quick find. The app bar's comment says later phases add search there.
- `/projects/KEY/items` (Phase 5 D26) lists a project's visible items with nine fixed columns, sorted by one column, 50 a page, kept current by the project's live stream.
- Board and backlog quick filters are Only mine and Recently updated (Phase 7 D17, Phase 8 D12). The backlog also matches key or summary with `ilike`.
- Item access has one definition, `itemAccess` in `src/modules/permissions/item-access.ts`, with `itemFilter` for lists. Unscoped, it covers every project the person can browse.
- Custom field values (`work_item_field_values`) already have per-type indexes "for filters (Phase 14)".
- Rich text (descriptions, long text fields, comments) is versioned JSON parsed in TypeScript (`content.ts`). There is no plain-text extraction for search yet.
- Background jobs (`src/infrastructure/jobs/`) run batched, resumable steps with a requester whose access each step rechecks, and keep processed, skipped and total counts. Kinds today: the workflow status move and rank rebalancing.
- Every status change goes through `transition-item.ts`. Every field change writes history through `writeHistory`, which also queues notices; `writeHistoryForItems` doesn't (Phase 13 C5).
- Components and versions don't exist yet (Phase 15).
- `docs/accepted-risks.md`: ITEMS-001 names "Search, filters or exports (Phase 14)" as a review trigger (C3). ADMIN-001's triggers include "any new admin action on accounts", which this phase doesn't add; C4 asks about its scope anyway. DEV-001 unchanged.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 8.6 lists "move or delete" in bulk edit. Moving items between projects, the trash and deleting are Phase 18 (2.8, 2.10), and `CLAUDE.md` forbids building later phases. | **Bulk edit in Phase 14 changes fields and transitions. Phase 18 adds bulk move and bulk delete to the same job and screen, when moving and the trash exist.** I'll note it in the Phase 18 plan. | A bulk move or delete without the single-item command would be a second, untested way to do it. |
| C2 | 2.3 lists components and fix versions as standard fields, and 13.2 adds affects versions. They don't exist until Phase 15. | **The language, builder, columns and bulk edit cover every field that exists now. Phase 15 adds `component`, `fixVersion` and `affectsVersion` to each, with tests.** | Nothing to filter on yet. The field list is one table, so Phase 15 adds rows to it. |
| C3 | ITEMS-001 lists search and filters as a review trigger. A query such as `key = WEB-8` or `parent = WEB-8` could show whether a hidden item exists. | **Keep ITEMS-001 unchanged. An item key the reader can't view is treated exactly like a missing one: it matches nothing and gives the same message, "WEB-8 not found or no access". Results, counts, sort order and paging use only viewable items.** The permission matrix compares the two. | Reveals nothing the item screen doesn't already. |
| C4 | A shared filter's text can name projects, items, people, statuses and option names. Someone it's shared with may not be able to browse a project it names, so the text could show a project key or item key they can't see. | **A shared filter runs for everyone it's shared with, limited to what they can view. Its text and builder show only when every project and item it names is one the reader can view; otherwise the reader sees the name, the results and "This filter refers to projects or items you can't view", and can't edit or copy it.** People, statuses and option names are organization-wide and show as written. | 8.4: "a shared filter still shows each person only what they can view". The query text is part of what they'd see. |
| C5 | Phase 13 C5 left bulk edit's notices to this phase. Per-item notices for 1,000 items would flood watchers and assignees. | **Bulk edit sends no per-item notices. When the job finishes, each person newly assigned an item, and each watcher of a changed item, who can view at least one changed item, gets one `bulk_changed` notice: "Ana changed 37 items, 12 assigned to you". Opening it lists the job's changed items the reader can view. Email follows the field changes choice, or the assigned choice when items were assigned to them.** | One mass action, one notice (Phase 13 C5). Assignees still learn of new work. |
| C6 | ADMIN-001: an organization admin signed in as a user could read the user's private saved filters and run bulk edits as them. | **Keep ADMIN-001, with its scope extended to saved filters and bulk edits, and no new controls.** | Bulk edits are item changes the scope already covers, recorded in history and audited (D27). Saved filters show only what the user can already view. |

## Decisions for the owner

### Filter language (8.1)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Shape of the language? | **Conditions `field operator value`, joined by `and`, `or`, `not` and brackets, then an optional `order by field [asc|desc], ...`. Keywords in any case. Values are words, `"quoted text"` or lists `(a, b)`. Up to 2,000 characters, 50 conditions and 5 levels of brackets.** Example: `project = WEB and status category != done and assignee = me order by priority`. | 8.1's example. Our own design, readable without a manual. Limits bound the SQL. |
| D2 | Fields? | **`project`, `key`, `type`, `status`, `status category`, `resolution`, `priority`, `assignee`, `reporter`, `watcher`, `label`, `sprint`, `parent`, `epic`, `linked`, `restricted`, `estimate`, `due`, `start`, `created`, `updated`, `summary`, `description`, `comment`, `text`, and custom fields by name in quotes, such as `"Customer tier"`.** `text` searches summary, description and comments together (D9). | Every field that exists (C2), plus the filtering Phases 6 and 9 left here. |
| D3 | Operators? | **`=`, `!=`, `in`, `not in`, `is empty`, `is not empty` for every field; `<`, `<=`, `>`, `>=` for numbers and dates; `~` (contains words) and `!~` for text fields. Each field accepts only its own operators, and the error says which.** | Enough for 8.1 without a function library. |
| D4 | Special values? | **`me` for people. Dates as `2026-12-31`, `today`, or relative days such as `-7d` and `+14d`, in the organization's time zone (Phase 13 C2). `sprint = active`, `sprint = planned`, and `sprint is empty` for the backlog. `restricted = yes`/`no`.** | Common needs in two words each. One time zone the product already has. |
| D5 | Names that match several things? | **Names match without regard to case. A status, type, resolution or option name matches every status of that name in the projects searched. A person is matched by email or by name; an ambiguous name is refused with the emails to choose from.** | Status names repeat across projects by design. People's names can repeat. |
| D6 | How is it compiled? | **A hand-written parser makes a typed tree (no parser package), checked against the field table, then compiled to Drizzle `sql` with every value as a parameter. Names (projects, statuses, people, options, items) are resolved to IDs first, and only among what the reader can see. The access filter is always added outside the compiled condition.** | `README.md` 7.11. The access filter can't be bypassed by `or`. |
| D7 | Errors? | **Each error names the position and what was expected ("Unknown field "stauts" at 1:1. Did you mean status?"). An invalid filter shows no results and keeps the text. Unknown project or item names give the same message whether missing or hidden (C3).** | People learn the language from its errors. |
| D8 | Sorting? | **`order by` takes any column field. Without it: by relevance when the filter has a text condition, otherwise by updated, newest first. The item key is always the last tie-breaker, so paging is stable.** Clicking a column header rewrites the `order by`. | 8.5: sort by any column. Both edit the same filter (8.1). |

### Full-text search (8.2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D9 | What is searchable? | **Summaries, the item key, labels, descriptions and comments. Not long text custom fields, attachments' names or contents, or history.** Deleted comments are left out. | 8.2 exactly. Files are area 10 Later. |
| D10 | How is it stored? | **`item_search_entries`: one row per item (summary weight A, key and labels B, description C) and one per comment (weight C), each with its item, project and a `tsvector`, plus the plain text for excerpts in quick find. Written in the same transaction as each change that alters it. GIN index.** An item matches when any of its entries matches. | The Knowledge Hub's design, proven at its load test. Separate comment rows keep each vector under PostgreSQL's 1 MB limit. |
| D11 | Query syntax inside `~`? | **`websearch_to_tsquery`: words, "quoted phrases", `or` and `-word`, up to 200 characters.** | Accepts any typed text without errors (Knowledge Hub D5). |
| D12 | Language? | **An organization setting in Organization settings: English (stemming, the default) or exact words (PostgreSQL `simple`) for other languages. Changing it rebuilds every vector in a background job and is audited as `organization.search-language-changed`.** | Knowledge Hub 8.6. Here a job, not one transaction, since items can reach 100,000 (`CLAUDE.md`). |
| D13 | Existing items? | **A custom migration queues a system job, `search-reindex`, which builds rows for every item and comment in batches of 200. Until it finishes, text conditions match only items already indexed, and the list says "Search index is being built".** No manual command. | The migration can't parse rich text; the job can. Nothing to remember after upgrading. |

### Results and the list view (8.3, 8.5)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D14 | Where? | **`/search`: the filter text and builder above a results list, the query and columns kept in the address. A search box in the app bar opens quick find (D24); its "Search for ..." opens `/search` with `text ~ "..."`.** | One screen for 8.1 and 8.5. Addresses can be bookmarked and shared, and still show each person only what they can view. |
| D15 | Project Items screen? | **`/projects/KEY/items` becomes the same list with `project = KEY` fixed and the project sidebar, keeping its live updates. The cross-project `/search` list doesn't update live; it has a Refresh button.** | One list to maintain. A live stream across every project would recheck access for every change in the organization. |
| D16 | Columns? | **Any field from D2 except `text`, `description` and `comment`, and any custom field except long text, chosen and ordered in a Columns menu, up to 20. Default: key, type, summary, status, priority, assignee, updated. Saved with a saved filter.** | 8.5 and 7.4. Rich text doesn't fit a cell. |
| D17 | Paging and counts? | **50 a page with numbered pages. The total counts only viewable items (8.3). Results past 10,000 show "10,000+" and page up to 10,000.** | Counting beyond that costs time and adds nothing to a list. |
| D18 | Side panel? | **Choosing a row opens a panel beside the list (full screen on phones) with the item's key, summary, status, main fields and description, read only, and "Open item". Arrow keys move between rows while it's open.** Editing stays on the item screen. | 8.5. Reusing the item screen's read components, without a second place for every edit. |
| D19 | Filter builder? | **A row per condition with field, operator and value pickers, joined by `and`. Pickers offer only what the reader can see. A filter using `or`, `not` or brackets shows "Edit this filter as text" instead of the builder. Changing either updates the other.** | 8.1: both edit the same filter. A builder for nested logic is hard to use and to make accessible. |

### Saved filters (8.4) and board quick filters (4.5)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D20 | Saving? | **Any active person saves a filter with a name (1 to 100 characters, unique per owner), its text, columns and sort. Private by default. Up to 200 per person. `/filters` lists My filters and Shared with me.** | 8.4. |
| D21 | Sharing? | **The owner shares with groups they belong to, SBUs they belong to, or projects they can browse. Shared filters run for each viewer under their own access, with C4's rule for the text. Only the owner edits, renames, reshares or deletes; anyone it's shared with can save a copy of what they can see.** Ownership doesn't move; an anonymized owner's filters are deleted. | 8.4, without sharing outward into places the owner can't see. |
| D22 | Board and backlog quick filters (4.5)? | **Project admins choose up to 6 filters shared with the project, in order, as extra quick filters on its board and backlog, combined with the others by `and`. A filter that stops being shared with the project drops off. An invalid one shows as disabled with its error to admins.** | Phase 7 C3. Only filters everyone on the board may run. |
| D23 | Filter history? | **Not kept. Saving overwrites; nothing is audited (D27).** | Personal tool, like notification choices. |

### Quick find (8.7)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D24 | Quick find? | **Ctrl+K (Cmd+K on a Mac) or the app bar's search box opens a dialog. An exact key opens straight to that item if the reader can view it. Otherwise it shows up to 5 items by summary words and prefixes, 5 projects (a project with a board also lists "Board"), and 5 saved filters the reader owns or that are shared with them, then "Search for ...". Keyboard only works, and screen readers hear the count of results.** | 8.7, adapted from Knowledge Hub D12. |

### Bulk edit (8.6)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D25 | Choosing items? | **Check boxes on the list, and "Select all N results" up to 1,000. The selection is the item IDs at that moment, stored with the job; items that change afterwards are still the ones edited.** | 8.6. Predictable: the person edits what they saw. |
| D26 | What can change? | **Assignee, priority, labels (add or remove), due date, start date, sprint (needs Manage sprints), custom fields except long text (set or clear), and a transition. A transition needs all items in one project and goes through `transition-item.ts` for each, with any required field (such as resolution) chosen in the dialog.** Up to 10 changes in one job. | 8.6 and `CLAUDE.md`: every status change goes through the transition command. Statuses differ by project. |
| D27 | How does it run? | **A `bulk-edit` job, 100 items per batch, one transaction each. Each item is rechecked with the requester's current access and the same command rules as a single edit (permissions, required fields, workflow). Each changed item gets history from the requester as usual, through `writeHistory` with notices off (C5). The job start is audited as `items.bulk-edit-started` with the count and project IDs only.** | `README.md` 7.7. Same rules as one edit; nothing new to trust. |
| D28 | Skipped items? | **`bulk_edit_items` records each item's outcome: changed, or skipped with a reason code (no access, not allowed, transition not available, required field missing, invalid value for that item's project). The job screen shows counts and the skipped keys with reasons; items the requester can no longer view count as "N items you can no longer view", without keys.** | 8.6: "reports which". Without leaking keys (C3). |
| D29 | Job screen and limits? | **`/bulk/<id>`, only for the requester, with progress, Cancel (finishes the current batch), and the result. One running bulk edit per person. Results kept 30 days.** Live progress by reloading every 2 seconds while it runs. | Phase 1's job runner already supports cancelling between batches. |
| D30 | Concurrency? | **Each changed item's `version` goes up, so an open item screen gets the usual conflict (2.9) on its next save of that field. Bulk edit doesn't check versions.** | The person chose "set this value on these items". |
| D31 | Live events? | **Each batch sends the usual item and project events after commit, IDs only, so open boards and item screens update.** | `CLAUDE.md`. |

### Access, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D32 | Permissions? | **No new permission codes. Searching needs only a session and returns what `itemAccess` allows (`project.browse`). Bulk edit checks each item's own permission per change (`items.edit`, `items.assign`, `items.transition`, `sprints.manage`).** Saved filters and quick find need a session. | `README.md` 6. Permissions already cover every action. |
| D33 | Logging? | **Filter text, search words and quick-find text are never logged or audited. Saved filter text is stored for its owner only.** | They can hold sensitive words. |
| D34 | Performance? | **Access is worked out once per query as a set of viewable item IDs, then joined. Measured in integration with 100,000 items and 50,000 comments: a typical filter, a text search and a count each answer within 1 second for a person in many projects.** The full load test stays Phase 21. | 100 users on 100,000 items (`README.md` 10). |
| D35 | Migration? | **One generated migration: `item_search_entries`, `saved_filters`, `saved_filter_shares`, `project_quick_filters`, `bulk_edit_items`, `organizations.search_language`, and `bulk_changed` added to the notice kinds. One custom migration queuing the `search-reindex` job (D13). Tested over Phase 13 data.** | `CLAUDE.md`. |
| D36 | New packages? | **None.** | PostgreSQL full-text search is built in; the parser is hand-written. |

## Adapted from the Knowledge Hub

| Knowledge Hub file | Here | Changes |
|---|---|---|
| `src/modules/search/entries.ts` | `src/modules/search/entries.ts` | Items and comments instead of pages, comments and files; key and labels at weight B; plain text from this product's rich text schema |
| `search-rules.ts`, `language.ts` | Same names | This product's language setting; the rebuild runs as a background job (D12) |
| Ranking and excerpts in `search.ts` | `src/modules/search/text-search.ts` | Only the `websearch_to_tsquery`, `ts_rank` and excerpt pieces; filters come from the filter language instead |
| Quick find dialog | `src/components/quick-find.tsx` | Items by key and summary, projects, boards, filters; Phase 3's shared components and tokens |

**Left out:** search results pages by kind, labels pages, favorites and recent items (Phase 17 owns recent items here), file names.

## Tables

| Table | Purpose |
|---|---|
| `item_search_entries` | Organization, project, item, comment (null for the item's own row), weighted vector, plain text, updated at; unique per item and comment |
| `saved_filters` | Organization, owner, name, query text, columns, sort, created and updated at; unique name per owner |
| `saved_filter_shares` | Filter, and one of group, SBU or project; unique per target |
| `project_quick_filters` | Project, saved filter, position; up to 6 per project |
| `bulk_edit_items` | Job, item, outcome, reason code; unique per job and item |

Also `organizations.search_language`.

## Rules

- Every list, count, quick find result, board quick filter and bulk edit notice uses `itemAccess`; the compiled filter is always inside it.
- User text becomes parameters only. Field names, operators and sort directions come from fixed tables.
- A hidden item, project or filter answers exactly as a missing one.
- Search entries change in the same transaction as the text they hold.
- Bulk edit uses the single-item commands' rules, batched, with history and access checked per item.

## In scope

1. The filter language: parser, field table, name resolution, compiler, errors (D1 to D8, C3).
2. Full-text entries, the language setting, the reindex job (D9 to D13).
3. `/search` and the project Items screen: builder, columns, sorting, paging, side panel (D14 to D19).
4. Saved and shared filters, `/filters`, board and backlog quick filters (D20 to D23, C4).
5. Quick find (D24).
6. Bulk edit: selection, dialog, job, skipped report, notices, job screen (D25 to D31, C1, C5).
7. Audit, migration, ADMIN-001 update (D27, D35, C6).

## Out of scope

Bulk move and delete (Phase 18, C1); components and versions in filters (Phase 15, C2); CSV export (Phase 19); filter subscriptions by email (area 8 Later); dashboards and gadgets on filters (Phase 16); recently viewed items (Phase 17); searching long text fields, file names or file contents; a live cross-project list (D15); nested logic in the builder (D19).

## Tests

- **Unit:** tokenizer and parser (every field, operator, value form, keyword case, quoting, limits, positions in errors, suggestions); the compiled SQL holds every value as a parameter, including hostile text (`'; drop table`, `%`, `\`, Unicode); `or` can't escape the access filter; relative dates in time zones; builder to text and back for every builder-shaped filter, and "edit as text" for the rest; plain text from rich text versions 1 and 2; sort building; bulk edit change validation.
- **Integration:**
  - each field and operator against real data, including custom fields of every type and names repeated across projects;
  - full-text: summary, key, labels, description, comments; a deleted comment drops out; edits update entries in the same transaction; the reindex job and the language change;
  - access: restricted items, their subtasks and projects the reader can't browse never appear in results, counts, sort, paging, quick find, quick filters or notices; hidden and missing keys give the same message;
  - saved filters: limits, sharing targets the owner may use, viewers' results under their own access, C4's hidden text, copies, deletion with the owner's anonymizing;
  - board and backlog quick filters chosen by an admin;
  - bulk edit: each change, transitions through the workflow rules, skipped reasons, rechecking access between batches, cancelling, one per person, history rows, `bulk_changed` notices and email, live events after commit;
  - performance with 100,000 items (D34);
  - upgrade over Phase 13 data: the reindex job queued and building entries, checks hold.
- **Permission matrix:** every new read (search, count, quick find, saved filter list and open, quick filters, bulk job screen, `bulk_changed` notice) and command (save, share, delete, copy, choose quick filters, start and cancel bulk edit, language setting) for every existing actor, on the open and restricted item and its subtask, hidden and missing compared exactly.
- **No text where it mustn't be:** after the browser run, audit, outbox, jobs, notices and logs hold no filter text, search words, descriptions or comments.
- **Browser:** a reader finds a story with the filter language and with the builder (the canonical scenario), sorts by a column, chooses columns, opens the side panel; saves, shares and opens a shared filter as another person; a restricted item disappears from that person's results; an admin adds a quick filter to the board; Ctrl+K finds an item by key and by words; a bulk edit of 120 items with one skipped, its report, and a watcher's single notice; axe on `/search`, `/filters`, quick find, the bulk dialog and job screen in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migrations reviewed and applied over Phase 13 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No filter text, search words, descriptions, comments or secrets in audit, outbox, jobs, notices, logs or the repository
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 14? |
|---|---|
| `next dev` timing near the 2-second live limit (Phases 10 to 13) | No; reported as runs come out |
| Comment anchors past the first page (Phase 13) | No |
| The unread count isn't live (Phase 13 D17) | No |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| Archived projects should refuse changes | Bulk edit will use the same check as single edits, so it applies once archiving exists (Phase 18) |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-14-Completion-Report.md`, with the same sections as before.
