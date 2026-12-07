# Phase 16: Reports and Dashboards Implementation Plan

**Status: approved by the owner as recommended, 2026-12-06 (C1 to C6 and D1 to D33).**

## Purpose

Add area 14:

- reports: sprint burndown, velocity, sprint report, cumulative flow, created vs resolved, and control chart (cycle time) (14.1);
- dashboards, private or shared with groups, SBUs or projects, like filters (14.2);
- gadgets: filter results, count by field (pie or bar), assigned to me, activity, sprint burndown, created vs resolved, and a text note (14.3);
- every report and gadget counts only items the viewer can view (14.4, 8.3);
- one shared chart style with light and dark modes (14.5).

A custom report builder and chart export are Later (area 14). The Roadmap doesn't mark this phase "port". The Knowledge Hub has no reports or dashboards, so nothing is adapted from it.

## Starting state, checked 2026-12-06

- `main` at `bfe3cd8`. Phase 15 accepted (its report's status is updated in this change). Migrations `0000` to `0025`.
- **What reports can be rebuilt from.** Phase 8 C4 chose to record, not report: `work_item_history` is append-only, with `created`, `status`, `status-moved` (the workflow move job), `resolution`, `sprint` and `estimate` rows, each with an instant. Sprints keep `started_at` and `completed_at`. `work_items.resolved_at` is set exactly while the status is in the Done category. The history table is indexed only by (item, instant).
- **Status categories.** Statuses belong to the project's workflow, each in `todo`, `in_progress` or `done`. Publishing a workflow can change a status's category; history keeps status IDs, not categories. Removed statuses keep their row and category.
- **Estimates** are points or hours per project (5.5, Phase 8 D14).
- **Saved filters** (Phase 14 D20, D21, C4): private or shared with groups, SBUs or projects the owner belongs to or can browse; they run under each viewer's access; their text is hidden when it names something the viewer can't view. Filters aren't audited.
- **Live updates:** streams are per project or per item (`live-rules.ts`), up to 10 per browser session. The cross-project `/search` list doesn't update live and has a Refresh button (Phase 14 D15).
- **Item activity** (9.4, Phase 12) is per item (`item-activity.tsx`). There is no cross-item activity feed.
- **Charts:** no chart library and no chart tokens. The only drawn graphics are our own SVG (the workflow diagram, Phase 6 C3) and the release progress bar (Phase 15). Theme tokens: `accent`, `info`, `success`, `warning`, `danger`, `muted` and eight project avatar colors.
- The organization's time zone exists (Phase 13 C2), used for due dates and Overdue.
- `docs/accepted-risks.md`: ADMIN-001 (C5 below), ITEMS-001 (C6 below), DEV-001 unchanged.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | Reports look back in time, but access is decided now. An item restricted today was visible last month. Using past access would need access history, which doesn't exist, and would show numbers about items the reader can't open. | **Every report and gadget uses the reader's access now, for every point on the chart. An item the reader can't view today is left out of the whole history, so the past can change after a restriction.** | 14.4 and 8.3: only what the reader can view, without exception. A chart that drops a dip when an item is restricted is honest about what the reader may see. |
| C2 | A status's category can change when a workflow is published, and history holds status IDs. | **Reports read each status's category as it is now, including removed statuses. The report page says "Categories as currently set in the workflow."** | Workflow versions keep snapshots, but replaying them per point adds complexity for an edge case. Teams rarely move a status between categories. |
| C3 | The Roadmap says reports are "built and tested with" the live stream. Dashboards draw from many projects, and Phase 14 D15 kept cross-project lists off the live stream because it would recheck access for every change in the organization. | **Project reports listen to the project's stream and refetch after item events, at most once every 10 seconds. Dashboards don't stream. They show "Updated at" with a Refresh button, and refetch on their own every 5 minutes while the tab is visible.** | Keeps the roadmap's promise where a stream already exists, and follows Phase 14 D15 across projects. |
| C4 | The activity gadget (14.3) is a feed across items. 9.4 is only on the item screen, and history rows for descriptions and comments carry content. | **The gadget lists recent history and comments on items the reader can view, in chosen projects or a saved filter's projects: who, when, item key and summary, and what changed ("changed Status to In progress", "commented"). Field values show for the same fields the item's history shows. Description values and comment text never show; they read "changed the description" and "commented".** | A feed reads more lines than the item screen. Leaving out the long text keeps it short and keeps content where the item screen shows it in full. |
| C5 | ADMIN-001: an organization admin signed in as a user could read, change, share and delete the user's private dashboards. | **Keep ADMIN-001, with its scope naming dashboards, and no new controls.** | Dashboards show only what the user can already view. Same as saved filters (Phase 14 C6). |
| C6 | ITEMS-001: reports and gadgets are new places where counts and keys appear. | **Keep ITEMS-001 unchanged. Counts, charts, lists and tooltips use only items the reader can view (C1), and never mention hidden ones, not even as "and 2 more".** The permission matrix compares a hidden and a missing item in every report and gadget. | Reveals nothing new. Noted for completeness. |

## Decisions for the owner

### Chart style (14.5)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | A chart library or our own? | **Our own small SVG chart components in `src/components/charts/`: line and step line, stacked area, bar (grouped and stacked), dot (scatter) with a line, and pie. No new package.** | Six chart forms. A library brings its own colors, markup and accessibility we'd have to override to pass axe and match the tokens. The workflow diagram already shows our own SVG works. |
| D2 | Colors? | **New theme tokens `chart-1` to `chart-8`, a fixed categorical order, with separate light and dark values chosen from our own palette (not Atlassian's). Checked by a unit test for colorblind separation between neighbors and 3:1 contrast against the chart surface, as the existing contrast test does. Series take colors in a fixed order and keep them when a filter changes the series. Status categories keep their existing tokens (To do `muted`, In progress `info`, Done `success`), so those charts match lozenges.** | 14.5. One order everywhere means a series looks the same in every report. |
| D3 | Reading a chart without color or a mouse? | **Every chart has a title, a legend when it has two or more series, axis labels with units, a hover and focus tooltip, and a "Show as table" toggle with the same numbers. Lines are 2 px; each series is also marked by shape or dash. No chart has two vertical scales.** | Each screen must pass axe at 320 px in both modes. The table is also how tests read numbers. |
| D4 | Dates and days? | **Days are in the organization's time zone (Phase 13 C2). Charts over more than 90 days group by week (Monday start).** | One day boundary for everyone on a shared dashboard. |

### Reports (14.1)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D5 | Where? | **A Reports entry in the project sidebar, for everyone with `project.browse`. `/projects/KEY/reports` lists the reports that fit the template: Scrum shows all six; Kanban and Basic show cumulative flow, created vs resolved and control chart. Each report has its own address, with its choices (sprint, date range) in the address.** | Every member reads reports. Sprint reports need sprints. |
| D6 | What do they measure? | **Scrum reports measure the project's estimate unit (points or hours), with an "Item count" switch. An item without an estimate counts 0 in estimate mode, and the report says how many viewable items have none. The other reports count items.** | 5.5. Showing missing estimates makes a flat line explainable. |
| D7 | Sprint burndown? | **For the active or a completed sprint: remaining work per day from start to end (or completion), a guideline from start scope to zero, and markers where scope was added or removed. Completed means a Done-category status. Rebuilt from `sprint`, `status`, `status-moved` and `estimate` history.** | 14.1. History already holds every input (Phase 8 C4). |
| D8 | Velocity? | **The last 7 completed sprints: committed at start and completed by completion, as grouped bars, with the average completed shown as a number, not a line.** | Committed versus done is what teams plan the next sprint from. |
| D9 | Sprint report? | **For a sprint: completed items, not completed items, items removed during the sprint, and items added after it started (marked), each listed with key, summary, status and estimate, plus the burndown above.** | 14.1. The lists answer "what happened" after the chart. |
| D10 | Cumulative flow? | **Items per status per day over a range (default 30 days, up to 365), as stacked areas in workflow order. With more than 8 statuses, it shows categories instead and says so. Optional: limit to item types.** | 14.1. Eight is the chart color limit (D2); a ninth color would be generated, which the style forbids. |
| D11 | Created vs resolved? | **Items created and items resolved per day (or week, D4) over a range, as two lines, with a "Cumulative" switch. Resolved means entering a Done-category status; reopening and resolving again counts again on the new day. Optional: limit to item types.** | 14.1. Follows `resolved_at` (Phase 6 D10). |
| D12 | Control chart? | **One dot per item that entered Done in the range: cycle time from first entering In progress to last entering Done, in days with one decimal. A rolling average line, and the median and average as numbers. Items that went straight from To do to Done are left out and counted. Optional: limit to item types.** | 14.1. "First started to finally done" is the simplest definition a team can check by reading history. |
| D13 | Subtasks and epics? | **Burndown, velocity and the sprint report count what is in the sprint: standard items, with subtasks following their parent (5.1) and counted through it. The other reports count every item type, with the type limit for those who want fewer.** | Matches how sprints hold work. Flow and cycle time are about each piece of work. |

### Dashboards (14.2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D14 | What is a dashboard? | **`dashboards`: owner, name (1 to 100 characters, unique per owner ignoring case), description (plain text, up to 500), layout (one, two or three columns), `version`. Up to 50 per person, 20 gadgets each.** | Small and plain. Limits keep a dashboard's page cost bounded. |
| D15 | Sharing? | **Exactly as saved filters (Phase 14 D21): private by default; the owner shares with groups or SBUs they belong to, or projects they can browse. Only the owner edits, renames, reshares or deletes. Anyone it's shared with can copy it. An anonymized owner's dashboards are deleted.** | 14.2 says "like filters". The same rules and code (`filter-access.ts`) mean one thing to learn and test. |
| D16 | Screens? | **A Dashboards entry in the app bar. `/dashboards`: My dashboards and Shared with me. `/dashboards/<id>`: the gadgets in columns, with "Edit" for the owner. In edit mode, gadgets are added from a list, configured in a dialog, and moved by drag (`@dnd-kit`, already installed) or by Move buttons for keyboard users.** | Dashboards cross projects, so they don't belong in a project's sidebar. Home is Phase 17 and gets no dashboard now. |
| D17 | A gadget's data source? | **A gadget reads either a project the viewer can browse or a saved filter. It always runs under the viewer's access, with `me` meaning the viewer. If the viewer can't see the chosen filter or project, the gadget says "This gadget uses a filter that isn't shared with you" (or "a project you can't view") and shows nothing else, not even the name.** | Sharing a dashboard must not share a private filter, or leak a project name. Same rule as Phase 14 C4. |
| D18 | Gadget settings? | **Stored as JSON per gadget, validated on the server by a schema per gadget type. They hold only IDs, choices and the note text.** | Settings differ by gadget. A schema per type keeps them checked without a table per gadget. |

### Gadgets (14.3)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D19 | Filter results? | **A source (D17), up to 5 chosen columns (Phase 14 D16's list) and 5, 10 or 20 rows, with the viewable total and "Open in search".** | Uses the list view's code. |
| D20 | Count by field? | **A source, a field (project, type, status, status category, priority, assignee, reporter, labels, components, fix version, or a single-choice custom field), and pie or bar. Pie shows at most 6 slices plus "Other"; bar at most 20 plus "Other", largest first. Each slice or bar opens the matching search.** | 14.3. A pie past six slices can't be read. |
| D21 | Assigned to me? | **The viewer's unresolved items assigned to them, by priority then due date, 10 rows with "Open in search".** | 14.3. Its own query, not a filter, so it needs no setup. |
| D22 | Activity? | **C4, from chosen projects or a filter's items, the latest 20, with "Show more" up to 100.** | 14.3. |
| D23 | Sprint burndown and created vs resolved? | **The same charts as D7 and D11, smaller. Burndown takes a Scrum project and shows its active sprint, or "No active sprint". Created vs resolved takes a source and 7, 30 or 90 days.** | One calculation, two places. |
| D24 | Text note? | **Plain text, up to 2,000 characters, line breaks kept, addresses shown as links (`https` only). No rich text or HTML.** | `CLAUDE.md`: no raw HTML. Plain text covers a heading or a link list. |

### Calculation, access, performance, live updates, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D25 | Where is the math? | **Pure functions in `src/modules/reports/` that take history rows and return series (unit tested with fixed histories), fed by queries that load only viewable items' rows (`itemAccess`). Dashboards in `src/modules/dashboards/`.** | `README.md` 5 lists both modules and 10 asks for unit tests of report calculations. |
| D26 | Precomputed tables? | **None. Reports compute on request from history. Results are not cached between people.** | Two people can see different numbers (14.4), so a shared cache would need access per row anyway. At 10 to 100 users this is affordable (D27). |
| D27 | Performance? | **Measured in integration, for a person in many projects: a 5,000-item project's 90-day cumulative flow, created vs resolved and control chart each within 1.5 seconds, a 300-item sprint's burndown within 1 second, and a 20-gadget dashboard within 3 seconds.** Ranges over 365 days are refused. | Bounded ranges keep the cost known. The load test stays Phase 21. |
| D28 | New indexes? | **`work_item_history` on (project, field, instant), and `item_comments` on (project, created at), for flow, burndown and activity.** | Today history is indexed only by item, so a project's range is a full scan. |
| D29 | Permissions? | **No new codes. Reports need `project.browse`. Dashboards need only an active account; each gadget checks its own source.** | 12.2 has no reports permission. Viewing a report is browsing. |
| D30 | Live events? | **Project reports refresh on the project's existing item events (C3). A new user event `dashboards`, IDs only, after commit, refreshes the owner's other open tabs after an edit. Shared viewers pick up changes on refresh.** | Nothing new on the project stream. |
| D31 | Audit? | **None for dashboards or gadgets, as for saved filters.** Note text is content and is never logged. | Phase 14 didn't audit filters. Dashboards change nobody's access to work. |
| D32 | Migration? | **One generated migration: `dashboards`, `dashboard_shares`, `dashboard_gadgets` and the two indexes. No backfill. Tested over Phase 15 data.** | `CLAUDE.md`. |
| D33 | New packages? | **None.** | D1. |

## Tables

| Table | Purpose |
|---|---|
| `dashboards` | Organization, owner, name, description, layout, version, created at, updated at |
| `dashboard_shares` | Dashboard and exactly one of group, SBU or project, as `saved_filter_shares` |
| `dashboard_gadgets` | Dashboard, type, column, position, settings (JSON, checked per type), version |

## Rules

- Every report, gadget, count, chart point, list row, tooltip and "Open in search" link uses `itemAccess` with the viewer's access now (C1).
- A gadget never shows the name of a filter or project the viewer can't see (D17).
- No description, comment or note text in audit, logs, live events or jobs.
- Charts follow D2 and D3; text uses text tokens, never a series color.

## In scope

1. Chart components, chart tokens and their checks (D1 to D4).
2. The six project reports and the Reports page (D5 to D13, C1 to C3).
3. Dashboards: tables, sharing, screens, editing (D14 to D18, C5).
4. The seven gadgets (D19 to D24, C4).
5. Indexes, live events, migration, ADMIN-001 update (D28, D30, D32, C5).

## Out of scope

A custom report builder and chart export (area 14 Later); personal analytics (15.3, Later); Home and a default dashboard (Phase 17); version reports, such as release burnup (not in 14.1); CSV of report data (Phase 19); caching or snapshot tables (D26); time tracking reports (not in 14.1).

## Tests

- **Unit:** each report's calculation from fixed histories, including scope added and removed mid-sprint, estimates changed mid-sprint, reopened items, the workflow move job's rows, removed statuses, days across a daylight-saving change, weekly grouping and empty ranges; gadget settings schemas; "Other" folding; note link detection (`https` only); chart color separation and contrast in both modes; dashboard name and limit rules.
- **Integration:**
  - each report against real history written by the real commands (create, transition, sprint start and completion, estimate edit, workflow publish with a status move);
  - a restricted item and its subtask left out of every report and gadget for a reader who can't view them, and included for one who can;
  - dashboards: create, edit, conflicts, limits, sharing like filters, copy, owner-only changes, deletion of an anonymized owner's dashboards;
  - gadgets with an unshared filter or an unbrowsable project showing the message without the name;
  - the activity gadget never returning description or comment text;
  - live refresh on the project stream; the `dashboards` user event after commit;
  - performance (D27); upgrade over Phase 15 data.
- **Permission matrix:** every report and every gadget type, the dashboard list, view, edit, share and copy, for every existing actor, with the open and restricted item and its subtask, hidden and missing compared exactly.
- **No text where it mustn't be:** after the browser run, audit, outbox, jobs, live events and logs hold no descriptions, comments or note text.
- **Browser:** a lead opens burndown and velocity after a sprint completes; a reader sees burndown and a shared dashboard gadget without the restricted bug, as the canonical scenario asks; a burndown updates in a second browser after a card moves to Done; a person builds a dashboard with each gadget type, rearranges it by keyboard and shares it with a group; a group member opens it and sees the unshared-filter message; "Show as table" on each chart; axe on every new screen and dialog in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 15 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No descriptions, comments, note text or secrets in audit, outbox, jobs, live events, logs or the repository
- [ ] No raw colors; the new chart tokens pass the contrast and separation tests
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 16? |
|---|---|
| `next dev` timing near the 2-second live limit (Phases 5, 10, 11) | Possibly: the live burndown test (C3) waits up to 10 seconds by design, so it uses its own limit |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No |
| "Count everything" at 550 ms (Phase 14) | No; Phase 21. Count gadgets use the same counting code |
| Release success message (Phase 15) | No, unless you want it here |
| Archived projects should refuse changes | No; reports and dashboards only read. Archived projects stay readable (1.6) when Phase 18 adds them |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-16-Completion-Report.md`, with the same sections as before.
