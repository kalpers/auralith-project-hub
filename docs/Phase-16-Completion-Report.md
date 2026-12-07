# Phase 16 Completion Report

**Status: accepted by the owner on 2026-12-06 (`2595359`, CI passed).**

## Summary

Projects now have six reports, and everyone has dashboards built from seven gadgets, all counting only what the reader can view (area 14). The plan was approved as recommended on 2026-12-06 (C1 to C6, D1 to D33).

- **Charts (14.5, D1 to D4).**
  - Our own SVG components in `src/components/charts/`: line and step line, stacked area, grouped bars, dots with a rolling line, pie, and a bar list. No new package.
  - Each chart has a title, a legend for two or more series, axis labels with units, a hover and focus tooltip, and "Show as table" with the same numbers. Lines are 2 px, and each series also has its own dash or shape. No chart has two vertical scales.
  - New theme tokens `chart-1` to `chart-8`, with separate light and dark values, always used in that order. Status-category charts use the existing To do, In progress and Done tokens, so they match lozenges.
  - Days are in the organization's time zone. Ranges over 90 days group by week from Monday.
- **Reports (14.1, D5 to D13).**
  - A Reports entry in the project sidebar for everyone who can browse the project. `/projects/KEY/reports` lists all six reports for Scrum projects, and cumulative flow, created vs resolved and control chart for Kanban and Basic.
  - Each report has its own address, and its choices (sprint, unit, range, item types, cumulative) live in the address.
  - **Sprint burndown:** for the active or a completed sprint. Shows remaining work per day, a guideline to zero, and scope added or removed. The note says how many viewable items have no estimate and the latest remaining amount.
  - **Velocity:** committed and completed for the last 7 completed sprints, with the average as a number.
  - **Sprint report:** the burndown, then completed, not completed and removed items, with added items marked.
  - **Cumulative flow:** items per status per day in workflow order, or per category when there are more than 8 statuses.
  - **Created vs resolved:** two lines, with a Cumulative switch. Reopening and resolving again counts again.
  - **Control chart:** cycle time from first entering In progress to last entering Done, with a rolling average and the median and average as numbers. It counts the items that skipped In progress and leaves them out.
  - Scrum reports measure the estimate unit or, with "Item count", items. Statuses are read by their category as currently set, and each report page says so (C2). Ranges over 365 days, or the wrong way round, fall back to the last 30 days and say so.
- **Dashboards (14.2, D14 to D16).**
  - A Dashboards entry in the app bar. `/dashboards` lists My dashboards and Shared with me and has a create form. A person can have up to 50 dashboards.
  - `/dashboards/<id>` shows the gadgets in one, two or three columns.
  - The owner's Edit mode adds gadgets (up to 20) through a dialog, changes their settings, removes them, and moves them by drag or Move buttons. The buttons move a gadget up, down, left or right, and a live message announces each move.
  - Edit mode also changes the name, description and layout. Narrowing the layout folds gadgets into the last column. The owner can also share and delete the dashboard there.
  - Sharing works as it does for saved filters: groups or SBUs the owner belongs to, or projects they can browse. Only the owner changes a dashboard. Anyone it's shared with can save a copy. An anonymized person's dashboards are deleted.
- **Gadgets (14.3, D17 to D24).**
  - **Filter results:** up to 5 columns and 5, 10 or 20 rows, with the total and "Open in search".
  - **Count by field:** by any of the plan's fields, as a pie (6 slices plus Other) or bars (20 plus Other). Each part links to its search.
  - **Assigned to me:** the viewer's own unresolved items.
  - **Activity:** the latest 20 entries, with Show more up to 100.
  - **Sprint burndown:** for a Scrum project's active sprint.
  - **Created vs resolved:** over 7, 30 or 90 days.
  - **Text note:** plain text with `https` links.
  - Every gadget runs under the viewer's access. If the viewer can't see the gadget's filter or project, it shows only "This gadget uses a filter that isn't shared with you." or "This gadget uses a project you can't view.", with no name.
- **Refresh (C3, D30).**
  - Report pages refetch after the project's item events, at most once every 10 seconds.
  - Dashboards don't use the live stream. They show "Updated" with a time and have a Refresh button, and they refetch every 5 minutes while the tab is visible.
  - A new user event, `dashboards`, carries IDs only and is sent after commit. It refreshes the owner's own other open tabs after an edit.

## Adapted from the Knowledge Hub

Nothing. The Knowledge Hub has no reports or dashboards.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. No new packages (D33).

## Policies

- **Visibility (README 6, C1, C6).**
  - Every report, chart point, table row, tooltip, gadget count, list and link uses `itemAccess` with the reader's access now.
  - An item the reader can't view today is left out of its whole history. Hidden items are never mentioned, not even as a count.
  - A project the reader can't browse, a sprint from another project, and a missing one all answer "not found". Organization admins get no access through their role.
  - A hidden dashboard answers like a missing one.
- **Permissions (D29).** No new codes. Reports need `project.browse`. Dashboards need an active account, and each gadget checks its own source for the viewer.
- **No content leaves.**
  - Dashboards and gadgets aren't audited (D31). Their changes put nothing in the outbox or jobs.
  - The `dashboards` event carries the user ID and the change kind only.
  - The activity gadget never shows description or comment text. It reads "changed the description" and "commented".
  - The integration test checks that audit, outbox and events hold no note text or settings.
- **Content.** Note text is plain text, checked on the server (line breaks kept, other control characters refused, up to 2,000 characters). Only `https` addresses become links, and `javascript:` and `http` stay as text. Settings are checked by a schema per gadget type and hold only IDs, choices and the note.
- **Transactions.** Every dashboard change is one transaction with no network calls. Creating a dashboard locks the owner's row so two creations can't pass the limit. Changes check the dashboard's `version`.

## Architectural decisions

- **Activity names values for fewer fields than the item screen (C4).** The plan said values show "for the same fields the item's history shows". The gadget names the new value only for status, assignee, priority, type, resolution and sprint ("changed Status to In progress"). Every other field reads "changed <field>". Description and comments read "changed the description" and "commented", as the plan says. The other fields' values, such as labels, estimates, custom fields and versions, need per-field lookups that would make a feed of up to 100 lines expensive. They also add little to a feed meant to show what is moving. The item screen still shows them in full. Say if you want the full list.
- **Burndown points run to the sprint's end.** Days after today carry no value, so the line stops at today and the axis still shows the whole sprint. The burndown note adds "Latest: N remaining." so the current number can be read without the table.
- **Each chart is drawn at its container's width.** It measures the container and draws the SVG at that width. The SVG may shrink with its container before the first measurement, so a dashboard reflows at 320 px without sideways scrolling.
- **The gadget dialog's trigger is a plain value** (`"add"` or the gadget's title), not a function. A server page can't pass functions to a client component.
- **Reports read status categories per status ID**, removed statuses included, and treat the workflow move job's `status-moved` rows as status changes.
- **A user live topic** (`{ user: "me" }`) joins the project and item topics. A user event reaches only that person's own streams. The 10-streams-per-session limit still applies.

## Migrations

| Migration | Contents |
|---|---|
| `0026_reports_dashboards` | `dashboards` (name 1 to 100 characters and not blank, unique per owner ignoring case; description up to 500; layout 1 to 3; `version`), `dashboard_shares` (exactly one of group, SBU or project, each once per dashboard), `dashboard_gadgets` (the seven types, column 0 to 2, position from 0, settings a JSON object of at most 20,000 characters, `version`). Shares and gadgets are deleted with their dashboard. Indexes `work_item_history_project_index` (project, field, instant) and `item_comments_project_index` (project, created at). Generated. |

Reviewed and applied to the development and test databases. `phase-16-upgrade.test.ts` applies it over Phase 15 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; `/dashboards`, `/dashboards/[id]`, `/projects/[key]/reports` and `/projects/[key]/reports/[report]` are listed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Licenses | Unchanged: no packages added or updated (D33) |
| `npm run test:unit` | **856 passed** (40 files) |
| `npm run test:integration` | **4,291 passed**, 1 skipped, none failed (45 files), after the last source change |
| `npm run test:e2e` with `CI=1` against the production build | Full suite, after the last source change: **115 passed** (115 tests), 10.8 minutes |
| `npm run test:e2e` against `next dev` | Not completed: the full run was stopped partway at the owner's request. The new spec passed 6 of 6 against `next dev` after the 320 px fix |
| `db:generate` | No changes; the migration reviewed |
| Permission matrix | The item matrix covers every exported operation of the reports, dashboards and gadgets modules, and the user live topic, for all 15 kinds of actor. A new "Phase 16 report reads" check runs for each reader. Burndown scope, the sprint report's lists, today's cumulative flow, cumulative created and the control chart all match what that reader can view. A project-shared dashboard's filter gadget includes the restricted item only for people in the restriction. A hidden dashboard answers exactly like a missing one |
| Screens and access | Four new pages, all needing sign-in. Reports need a project the reader can browse. A dashboard needs the reader to own it or have it shared with them. Added to `accounts.spec.ts`'s page list and `look-and-feel.spec.ts`'s screens and phone list. Each passes axe in light and dark mode, and reflows at 320 px |
| Text in audit, outbox, jobs and events | After the production-build browser run: 133 audit rows, 92 outbox rows, 5 job rows and 21 notifications. None held the run's words (the note "Tide tables" and its address, the item summaries, "Survey overview", "Ada's private list"). As a control, 1 dashboard row, 2 gadget rows and 6 item rows did. The integration test checks the same for note text and settings |
| Performance (D27) | A person in many projects, with a 5,000-item project. Cumulative flow over 90 days 220 ms, created vs resolved 176 ms, control chart 232 ms, a 300-item sprint's burndown 59 ms, and a 20-gadget dashboard 823 ms. All within the plan's limits (1.5 s, 1 s and 3 s) |
| Theme tokens | 8 new chart tokens. `theme.test.ts` checks each for 3:1 against every surface in both modes. It also checks that neighboring colors stay apart: at least 8 (OKLab ×100) for protan, deutan and tritan vision and 15 for full color vision, with a control pair that must fail. No raw colors in components |
| Atlassian names, icons, colors or copy | None. Icons are Lucide's `Gauge` and `ChartColumn`, the palette is our own, and the wording is this product's own |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, and no Drizzle in components. Actions only call modules |
| Secrets | None in the changed and new files |
| CI | **Passed**, as reported by the owner on 2026-12-06 |

### Browser runs

- **The new spec's first runs.** Fixes in the test itself:
  - Strict-mode clashes between same-named buttons and fields. These now use exact names and role selectors in the gadget dialog.
  - Sharing raced a refresh after the keyboard move. The test now waits for the move to show first.
  - axe read dark-mode contrast in the middle of the theme transition. The test now runs with reduced motion.
- **320 px.** The dashboard was 669 px wide on a phone. Each chart's SVG started at 640 px before it measured its container, and that width pushed the container out. Fixed in `charts.tsx` by letting the SVG shrink (`max-w-full`); the spec then passed 6 of 6.
- **`next dev` sign-in loop.** In one session, Turbopack kept reporting "[Fast Refresh] rebuilding" and the sign-in page reloaded without end. `releases.spec.ts` showed the same thing, so it doesn't come from this phase. Deleting `.next/dev` fixed it, as in Phases 14 and 15.

## Tests executed

- **Unit:**
  - `report-rules.test.ts` (new):
    - Days and instants in a time zone, across a daylight-saving change. Weekly grouping after 90 days, and the range from the address.
    - Replaying history. Burndown by estimate and by count, with scope added and removed, estimates changed mid-sprint, and missing estimates.
    - Velocity and the sprint report's outcomes.
    - Cumulative flow, including the switch to categories past 8 statuses and the workflow move job's rows.
    - Created vs resolved with reopening, and the control chart with skipped items and empty ranges.
    - Folding slices into Other.
  - `dashboard-rules.test.ts` (new): names, descriptions, settings schemas per type, note text and `https`-only links, column folding, moving gadgets.
  - `chart-scale.test.ts` (new): ticks, label spacing, value formatting, pie arcs.
  - Changed: `theme.test.ts` (the chart tokens), `live-rules.test.ts` (user events reach only their owner's user streams).
- **Integration, `tests/integration/reports/reports.test.ts` (new, 11 tests):**
  - Which reports each template has. Strangers and organization admins get "not found".
  - Burndown from the committed estimate down to done work, for the reader's items only. Scope added after the start, missing estimates, and no report before a sprint starts.
  - Velocity and the sprint report. A sprint from another project gets "not found".
  - Cumulative flow today, and created vs resolved, including the refused ranges.
  - The control chart. Limiting by item type, ignoring types the project doesn't use.
- **Integration, `tests/integration/dashboards/dashboards.test.ts` (new, 10 tests):**
  - Create, the 50-dashboard limit, and renaming and narrowing with folding and version conflicts.
  - Sharing like a filter, with owner-only changes and copying. An anonymized person's dashboards are deleted.
  - Settings checked per type and source, the 20-gadget limit, moving and renumbering.
  - Each viewer's gadget results, and the unshared-source message without the name.
  - Activity without description or comment text, with Show more. No note text or settings in audit, outbox or events.
- **Integration, `report-performance.test.ts` (new):** D27's measurements above, in a database of its own.
- **Upgrade (`phase-16-upgrade.test.ts`, new):** Phase 15 migrations and data, then Phase 16. Items, history and comments are unchanged, the two indexes exist, and the new tables start empty. Every new check and unique index refuses what it should, and deleting a dashboard takes its shares and gadgets.
- **Live updates:** a dashboard change reaches its owner's own user stream and no one else's.
- **Permission matrix and seed test:** see Validation results. The seed test lists the three new tables.
- **Browser (`reports-dashboards.spec.ts`, new, 6 tests):**
  - A lead opens velocity and burndown after a sprint completes, and reads their tables.
  - A reader's burndown and sprint report leave out the restricted bug.
  - A burndown updates in a second browser after a card moves to Done.
  - A person builds a dashboard with each gadget type, moves one by keyboard, and shares it with a group.
  - A group member sees the unshared-filter message and no restricted bug.
  - The dashboard, its edit mode and two reports reflow at 320 px.
  - axe runs on each screen and the gadget dialog, in light and dark mode. `tests/helpers/report-fixtures.ts` writes the sprints and history through the real commands.
- **Older browser specs updated:** `accounts` lists the four pages. `look-and-feel` checks them in both modes and at 320 px. Its fixture has a six-gadget dashboard.

## Not tested

- **A workflow publish that moves a status, with reports read afterward.** No integration test does this. The unit tests replay the move job's `status-moved` rows, and the job itself was tested in Phase 6.
- **Dragging gadgets with a pointer.** The browser test moves a gadget with the keyboard Move buttons. Drag and the buttons call the same move action.
- **The 5-minute dashboard refetch and its visibility check.** The browser test uses Refresh, and the refetch itself is the existing `AutoRefresh` component.

## Remaining issues

- **The activity gadget's named values (C4)**, see Architectural decisions. Your call whether the narrower list stays.
- **`next dev` sign-in loop.** It came back once and cleared after deleting `.next/dev`.
- Carried over: the 2-second live checks on `next dev`, the backlog's "Open the full form" not carrying the sprint, "count everything" at 550 ms, the release success message, and archived projects, which don't exist yet.

## Files

**New:**
- **Schema and migration:** `src/db/schema/dashboards.ts`; `0026_reports_dashboards.sql` and its snapshot.
- **Modules:** `src/modules/reports/` (`report-rules.ts`, `reports.ts`), `src/modules/dashboards/` (`dashboard-rules.ts`, `dashboards.ts`, `gadgets.ts`), `src/infrastructure/color/separation.ts`.
- **Pages and components:** `src/app/projects/[key]/reports/` (`page.tsx`, `[report]/page.tsx`, `report-text.ts`), `src/app/dashboards/` (`page.tsx`, `actions.ts`, `[id]/page.tsx`, `[id]/dashboard-grid.tsx`, `[id]/gadget-body.tsx`, `[id]/gadget-dialog.tsx`), `src/components/charts/` (`charts.tsx`, `burndown-chart.tsx`, `chart-scale.ts`).
- **Tests:** `report-rules.test.ts`, `dashboard-rules.test.ts`, `chart-scale.test.ts`, `tests/integration/reports/` (`reports.test.ts`, `report-performance.test.ts`), `tests/integration/dashboards/dashboards.test.ts`, `phase-16-upgrade.test.ts`, `tests/e2e/reports-dashboards.spec.ts`, `tests/helpers/report-fixtures.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Schema:** the schema index and migration journal; the two indexes in `work-items.ts` and `comments.ts`.
- **Modules:** live events, hub and rules (the user topic and `dashboards` event), filter access (shared by dashboards), user anonymizing (deletes dashboards).
- **Pages and components:** `globals.css` (chart tokens), the app bar, the project sidebar, `auto-refresh.tsx` (`whileVisible`), `live-refresh.tsx`, the search results list (`ResultCell` exported), `live-response.ts`, `page-data.ts`.
- **Tests:** `theme.test.ts`, `live-rules.test.ts`, the item matrix, the seed test, the live hub test, `accounts.spec.ts`, `look-and-feel.spec.ts` and `look-accounts.ts`.
- **Docs:** `accepted-risks.md` (ADMIN-001 scope for C5, ITEMS-001 review for C6), the Phase 15 report's status.

`git status` lists them all.
