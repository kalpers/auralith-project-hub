# Phase 19: Import and Export (CSV) Implementation Plan

**Status: approved by the owner, 2026-12-09, as recommended (C1 to C6, D1 to D26).**

## Purpose

Build the two approved features the Roadmap lists for this phase:

- 17.1 export the current filter or list to CSV, only items the person can view, with the columns shown;
- 17.2 import CSV into one project, with a preview, field mapping and a dry run. It runs as a background job.

17.3 (backups) is Phase 20. 17.4 (Jira import) is Phase 23. Neither is built here.

## Starting state, to confirm when the plan is approved

Checked 2026-12-09 from the repository, to be rechecked before coding:

- `main` at `8a3d789`, working tree clean. Phase 18 is accepted.
- `README.md` already names the `import-export` module (`src/modules/import-export/`, not yet created) and the `import-csv` workflow (`src/workflows/import-csv.ts`, not yet created). Rule 5 lists import among the commands that take an idempotency key. Rule 7 and `CLAUDE.md` say work on more than a few hundred items runs as a batched background job.
- No CSV code exists in `src/` except demo-data tooling. No export route and no upload route for import.
- Lists, search and saved filters already carry `columns` (`src/modules/filters/filter-fields.ts`: `parseColumns`, at most 20, known columns only, never description, comment or text). Export reuses them.
- Items are made through the create command (`createItemIn`); Phase 18's clone showed the cost: about 60 statements per item (clone of 50 subtasks took 5.9 s).
- Job kinds are registered in `src/infrastructure/jobs/job-kinds.ts` (bulk edit, delete project are the models). Files use the Phase 11 upload and stored-object path.
- `docs/accepted-risks.md`: ITEMS-001 names "Exports (Phase 19)" as a review trigger (C1). ADMIN-001 gains the new actions (C2).

## Port

Not a port phase. Nothing is copied from the Knowledge Hub, and nothing is imported from it.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | ITEMS-001 review trigger: an export is a new place item keys and numbers are shown, and a file leaves the permission boundary. | **An export contains only items the reader can view at the moment the file is made, chosen with the same filter compiler and access filter as the list. Hidden and missing keys are never mentioned: no count of skipped rows, no "N items hidden". Related values (epic, parent, links, sprint, versions, people) follow the same rule: an epic or parent key is written only if the reader can view it, else the cell is empty.** Keep ITEMS-001 unchanged. | Same identical-response rule as every other read path. |
| C2 | ADMIN-001: an organization admin signed in as a user could export everything that user can view, and import into that user's projects. | **Keep ADMIN-001 with its scope naming export and import and no new controls.** Export and import are audited under the acting user. | Same reasoning as Phases 14 to 18. |
| C3 | CSV injection: a cell starting with `=`, `+`, `-`, `@`, tab or carriage return runs as a formula when opened in a spreadsheet. `CLAUDE.md` says no scripts in content. | **Export prefixes such cells with a single quote. Import strips nothing from the user's text, but treats cells as text only and runs the same server-side content validation as the create form.** | Standard OWASP defence. Stored values stay faithful, the export is safe to open. |
| C4 | Export of descriptions. 17.1 says "the columns shown", and filters never offer description or comment as columns. | **Description, comments, history, work logs and file names are not exported.** | Matches the columns rule and the "never log descriptions" spirit. If you want descriptions exportable, say so and it becomes a decision first. |
| C5 | Import of descriptions. Imported text must be valid content (no raw HTML or scripts). | **A description column is importable as plain text and stored through the existing content path (paragraphs, no HTML). Anything the content validator refuses makes that row invalid in the preview, never silently altered.** | Server validates content. |
| C6 | Import needs a file upload; the upload path is built for attachments. | **Use a dedicated import upload: CSV only (checked by content, not extension), at most 5 MB and 5,000 data rows, held as a temporary stored object, deleted when the job ends, is cancelled, or after 24 hours. It is not an attachment and not shown on any item.** | Bounded input, no new storage design. |

## Decisions for the owner

### Export (17.1)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Where is Export? | **A button on the project item list (`/projects/<key>/items`) and on search results (`/search`), exporting the current filter text, sort and columns exactly as shown. Not on boards, backlogs, reports or dashboards.** | 17.1 says "current filter or list". Fewer new surfaces. |
| D2 | Who may export? | **Anyone who can view the list. No new permission.** Export only returns what they can already see. | Permissions, not roles. A separate permission is a possible later hardening. |
| D3 | How is it delivered? | **A route handler streams the file (UTF-8 with BOM so Excel reads it, comma separated, CRLF, RFC 4180 quoting). It re-runs the filter on the server from the address; the client sends no item IDs.** Name: `<KEY or "search">-<date>.csv`, never containing item text. | Thin route, user text never becomes SQL (the filter compiles to parameterized SQL). |
| D4 | Size? | **Up to 5,000 rows synchronously, streamed in batches of 500 inside a read-only snapshot transaction. More than 5,000 matches: the export is refused with the count of viewable matches and a message to narrow the filter.** | README rule 7 says a few hundred items go background; a streamed read is cheap and writes nothing. A background export would need a download store and expiry, which is more than the approved feature asks. See D5. |
| D5 | Background export for large sets? | **Not in this phase.** | Out of the approved text. Revisit in Phase 21 with load results. |
| D6 | Which columns? | **The columns on screen, in order, as the same column ids (`parseColumns`). Cells use the display value: key, summary, status name, people by display name, dates ISO 8601, labels `;`-joined, custom fields by their text value. The item key is always the first column even if not chosen** (so the file can be re-imported). | 17.1 and import round trip. |
| D7 | Rate limit and audit? | **Audited as `items.exported` with project or "search", row count and column ids, never filter text, summaries or values. A person may start 10 exports a minute.** | No content in audit. Phase 20 owns general rate limits; this is one small guard. |

### Import (17.2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D8 | Who may import, and where? | **`/projects/<key>/import`, for holders of `items.create` in that project, into that one project. Refused on an archived project (existing `archived` error), while an import or bulk job is running on it, and for a restricted-by-role actor that lacks `items.create`.** A new permission `items.import` is not added. | 17.2: one project. Reuses existing permission checks. |
| D9 | Flow? | **Four steps: upload; map columns; preview and dry run; start. State lives in a new `import_runs` row (see D20) so it survives a page refresh.** | 17.2 names preview, mapping and dry run. |
| D10 | Mappable fields? | **Summary (required), type, priority, status, assignee, reporter, labels, due date, start date, estimate, parent key (or a row reference), description (C5), components, fix versions, custom fields the project uses. Not importable: key, sprint, rank, attachments, comments, history, work logs, links, restrictions, resolution date.** Unmapped columns are ignored. | Keeps import to fields that are safe to set; Jira import (Phase 23) handles the rest. |
| D11 | How are values resolved? | **By name, case-insensitively, against what the project uses: types, priorities, statuses of the item's workflow, components, versions; people by email or exact display name among people who can be assigned in the project; labels created as needed. An unknown value makes that cell an error shown in the preview with row and column; it never creates a type, priority, status, component, version or user.** | Import must not invent admin data. |
| D12 | Status on import? | **A mapped status becomes the item's starting status only if it is one the workflow lets a new item start in or reach through "create in status"; otherwise the row is an error. Unmapped: the initial status. The status change goes through the create command's defined initial-status step, not a transition, and is recorded as "created".** | Rule: every status change goes through the transition command; creation is not a change. Needs confirmation (see C7 below). |
| D13 | Parents and subtasks? | **A `parent` column holds either an existing item key in the project or a `row:N` reference to an earlier row of the same file. Parent must be a type that may have that child; epics are linked through the epic field only by existing key. Parents after their children are refused.** | Deterministic, one pass. |
| D14 | Dry run? | **The dry run runs the same parsing, resolution and create-command validation for every row inside a transaction that is rolled back, and reports counts (would create, errors, warnings) and the first 200 problems with row, column and message. Nothing is written, nothing is notified, no item numbers are consumed.** | 17.2. Rolled-back work also catches rules a pure parser would miss. |
| D15 | Real run? | **Takes an idempotency key. A background job processes rows in batches of 100, each batch one transaction through the create command, so item rules, history, search entries, watchers and ranks behave exactly as when typed in. Failed rows are skipped and listed; successful rows stay. Items created by one import are tagged in history ("created by import") and in `import_runs`. Notifications: the assignee and project watchers get no per-item notification; the person who started the import gets one outbox notice with counts.** | README rule 7 and rule 5. Avoids a flood of notices; per-batch commit keeps work resumable. |
| D16 | Speed? | **Phase 18 showed about 120 ms per created item. 5,000 rows is therefore roughly 10 minutes in the background. Accepted; no bulk insert path that would duplicate the create command's rules.** The job reports progress. | Consistent with the Phase 18 decision not to bypass the create command. If you want faster, the row cap goes down instead. |
| D17 | Row cap? | **5,000 data rows, 5 MB, 100 columns, 32 KB per cell. Larger files are refused at upload with the limit named.** | Bounds the job. |
| D18 | Cancel and resume? | **The starter or a `project.administer` holder may cancel; created items stay. A job interrupted by a restart resumes from the last committed batch. Re-running the same file is a new import; duplicates are not detected.** | Simple and honest. Duplicate detection would need a key column; out of scope. |
| D19 | Result report? | **A result page with counts and a downloadable CSV of failed rows (original cells plus an error column), available 7 days, visible only to the starter and project administrators.** | Needed to fix and retry. The failed-rows file holds user data, so it expires and is audited by count only. |

### Data, audit, performance

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D20 | Tables? | **`import_runs` (id, organization, project, started by, status, mapping JSON of column index to field, counts, stored object ID for the upload, created and finished instants). `import_run_errors` (run, row number, column, code; no cell values, so the error file is rebuilt from the stored upload while it exists).** No placeholder tables for later phases. | Resumable state; no content in table rows beyond the temporary upload. |
| D21 | Audit events? | **`items.exported`, `imports.started`, `imports.completed`, `imports.cancelled`. IDs, keys, counts and column names only, never cell values.** | `CLAUDE.md`: no content in audit. |
| D22 | Live and notifications? | **Created items announce through the normal live events (IDs only, after commit). One outbox notice to the starter on completion.** | Rules. |
| D23 | New packages? | **None. CSV is parsed and written with a small module in `src/modules/import-export/` (a state machine parser handling quotes, embedded newlines, BOM and CRLF; tested against RFC 4180 cases).** A library would add an unreviewed dependency for roughly 150 lines. | `CLAUDE.md`: free, AGPL-compatible packages only; fewer is easier. |
| D24 | Migration? | **One generated migration for the two tables. No backfill.** | `CLAUDE.md`. |
| D25 | Performance targets? | **Export of 5,000 rows with 8 columns streams the first byte within 1 second and finishes within 10 seconds over a 5,000-item organization. Dry run of 1,000 rows within 60 seconds. Real import measured and reported, not gated beyond a regression bound.** | Honest targets given Phase 18 numbers. |
| D26 | Screens? | **Export button and the import wizard use the shared components and theme tokens; the wizard is keyboard operable, axe-clean in both modes and at 320 px.** | `CLAUDE.md`. |

## Rules

- Every export row passes the item access filter at the time of the read; hidden and missing items are indistinguishable and uncounted (C1).
- Import writes only through the create command; no direct inserts into item tables.
- No cell values, summaries, descriptions or file names in audit, logs, outbox, jobs, live events or error rows.
- The uploaded file is deleted when the import ends, is cancelled, or after 24 hours.
- Exports and imports of trashed items: trashed items are not exported (they are absent from every read path).

## In scope

1. CSV writer and reader module, with injection guard (C3, D23).
2. Export from the item list and search (D1 to D7).
3. Import wizard: upload, mapping, preview, dry run, job, result and failed-rows file (D8 to D19).
4. Migration, audit names, ADMIN-001 and ITEMS-001 notes (D20 to D24, C1, C2).

## Out of scope

Background export of more than 5,000 rows; export of boards, reports, dashboards or backlogs; exporting descriptions, comments, history or work logs (C4); importing links, sprints, attachments, comments or work logs; updating existing items from CSV; duplicate detection; XLSX; import across several projects; Jira import (Phase 23); backups (Phase 20); anything from later phases, including placeholder tables.

## Tests

- **Unit:** CSV reader and writer (quotes, embedded newlines and commas, BOM, CRLF and LF, empty cells, ragged rows, limits), formula guard, column mapping, value resolution by name, parent and `row:N` rules, status rules, dry-run report shaping.
- **Integration (real PostgreSQL):**
  - export returns exactly the viewable items of the filter, with hidden and missing items leaving no trace (rows, count, message), restricted items excluded for outsiders, parent and epic cells blank when not viewable, trashed and archived-hidden items handled as stated;
  - export above 5,000 matches is refused; the audit holds counts and column ids only;
  - import: dry run writes nothing and consumes no numbers; real run creates items through the create command with history, search entries and ranks; unknown values give row errors and create nothing; parents by key and `row:N`; batch failure skips only the bad rows; idempotent start; cancel; resume after a simulated restart; archived project refused; actor without `items.create` refused with the same response as a missing project for non-viewers;
  - the upload is deleted after completion, cancel and expiry; the failed-rows file is limited to the starter and administrators and expires;
  - no cell values anywhere in audit, outbox, jobs, live events, logs or `import_run_errors`;
  - performance (D25); upgrade over Phase 18 data.
- **Permission matrix:** export, the import steps (upload, map, dry run, start, cancel, result, failed-rows file) for every existing actor, hidden and missing compared exactly.
- **Browser:** a user filters the list, exports and the file holds only the shown rows and columns; imports a CSV with an error row, reads the preview and the dry run, starts it, sees the items, downloads the failed rows; an outsider and a hidden item show nothing; axe on the export control and every wizard step in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 18 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No cell values, summaries, descriptions, comments, file names or secrets in audit, outbox, jobs, live events, logs or the repository
- [ ] No raw colors; new screens use shared components
- [ ] ADMIN-001 and ITEMS-001 notes updated after approval
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 19? |
|---|---|
| Clone and move speed (Phase 18 deviation 1) | Informs D15, D16; no change to clone or move here |
| Archive notification to the project lead (Phase 18 deviation 3) | No |
| `next dev` live timing and sign-in loop | No |
| Owner role is a PostgreSQL superuser | No, Phase 22 |

## Questions needing an answer before coding

- **C4:** keep descriptions out of exports (recommended)?
- **D5/D16:** accept a 5,000-row synchronous export cap and roughly 10 minutes for a 5,000-row import?
- **D12:** allow a mapped status at creation through the create command's initial-status step (recommended), or always start imported items in the initial status?
- **D2:** no new permission for export (recommended)?

## Required Phase Completion Report

`docs/Phase-19-Completion-Report.md`, with the same sections as before.
