# Phase 9 Completion Report

**Status: accepted by the owner, 2026-12-03. Committed as `fc6f531`; CI passed.**

## Summary

Items now sit in a three-level hierarchy. Items can be linked to each other, and epics are planned on a timeline.

- **Epics (6.1).** Epic is now its own level, alongside standard items and subtasks. A story, task or bug can belong to one epic in its project. A subtask stays under its item, and its epic is shown read-only as that item's epic. Organization admins can add more epic types under Item types.
- **Choosing an epic.** People who can edit an item choose its epic in the create form or in the item screen's Epic field. An epic's screen also has:
  - "Create child item";
  - "Add an existing item" by key;
  - a "Child items" list of up to 100 children, with "Show more".
- **Progress (6.2).** Progress counts done items out of all items, and the done estimate out of the total estimate, with how many aren't estimated. It counts only the children the reader can view, and leaves subtasks out. It is shown on:
  - the epic's screen;
  - the timeline;
  - the backlog's epics panel;
  - the board's epic lanes.
- **Links (2.6).** The four built-in types are blocks, relates to, duplicates and clones, each read the right way from either end. Items can be linked across projects. An item screen's Links section shows only links whose other end the reader can view. It adds links through a search by key or words, and removes them. An item can hold at most 500 links.
- **Start date.** A new standard field, editable on the item screen and in the create form. The start must be on or before the due date.
- **Timeline (6.3, 6.4).** `/projects/KEY/timeline` appears under "Timeline" in the sidebar of any project that uses an epic type. It shows:
  - one row per open epic (Done epics on request), by rank;
  - an epic's children when it is expanded;
  - bars from start to due date, or a marker on an item's one date, or "No dates";
  - Weeks, Months and Quarters zoom, and a Today line;
  - "blocks" links as lines, with a red line and the words "Starts before KEY ends" where an item starts before its blocker ends.

  People who can edit items drag a bar to move it or drag either end to change one date, on wide screens. Every row's menu has "Edit dates", the path for keyboards and phones.
- **Board and backlog.** The board has "Epic" swimlanes with progress. Cards and backlog rows show their epic. The backlog has an epics panel that filters to one epic or to "No epic".
- **Live updates.** Changing an epic, adding or removing a link, and changing dates all send each involved item's own `updated` event, checked per reader. The timeline reads one row again per event and falls back to a full refresh.

C1 to C4 and D1 to D24 were built as approved on 2026-12-03. The ITEMS-001 review (C3) is recorded in `docs/accepted-risks.md`. Details decided while building are under Architectural decisions.

Nothing was ported. The Knowledge Hub has no epics, links or timeline.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. No new packages (D24).

## Policies

- **Visibility (README 6, C3).**
  - Every new read filters by what the reader can view: child lists, progress, the epic field and picker, link lists, the link search, the timeline and its one-row read, epic lanes, the epics panel and history.
  - A link, epic or history row whose other item is hidden is left out entirely, never shown as "hidden".
  - A hidden epic shows as no epic. A conflict on the Epic field reports the hidden epic as none, so its ID never comes back.
  - Naming a hidden epic is refused as not found, and that check comes before the "nothing changed" shortcut, so it can't reveal anything.
  - A timeline one-row read gives the same empty answer for a hidden, missing or filtered-out item.
- **Restrictions (C4).** An epic's restriction doesn't reach its children. Only subtasks follow their parent.
- **Permissions (D3, D9, D15).**
  - Setting an epic needs `items.edit` on the item and `project.browse` on the epic.
  - Adding or removing a link needs `items.edit` on the item it is done from and `project.browse` on the other end.
  - Saving dates needs `items.edit`.
  - The timeline needs `project.browse`.
- **Locks.** A link locks both ends in ID order. Epic changes and date saves lock the item. Dates are saved with both shown values, so a change made elsewhere comes back as a conflict (2.9).
- **History (D12).** `parent`, `link` and `startDate` rows hold IDs and days only, never keys or summaries. A link writes a history row on both ends. Only the item it was made from counts as edited (version and updated time).
- **Audit (D22).** No new audit events.
- **Live updates (D21).** Item events only, with IDs, sent after commit and checked per reader. An epic change announces the item once for its old epic and once for its new one. A link announces both ends.

## Architectural decisions

As approved in `docs/Phase-9-Hierarchy-Links-Timeline-Implementation-Plan.md`. Details decided while building:

- **Restricting an item now also notifies the items linked to it** (`announceLinkedItems` in `links.ts`, called from both restriction commands). Without it, another person's open screen of a linked item kept showing the link until reload. The browser test for D21 expects it to disappear. Each event is the linked item's own and is checked per reader on that item, so nothing about the restricted item reaches anyone.
- **The backlog's epic filter uses the epic's number** (`?epic=12`, or `?epic=none`), not `?epic=KEY-12` as D19 says. An epic is always in the backlog's own project, so the number is enough. The timeline's expanded epics use the same form (`?open=1,3`). Unknown or hidden numbers match nothing.
- **The timeline's one-row read falls back to a full refresh** when an event is about an item not shown, a new item, or a child whose epic changed. It also does so when an epic leaves the timeline. In all other cases it patches the row and its epic's progress in place.
- **Link types come back in 2.6's order** (blocks, relates, duplicates, clones), then any later types by name. All four are seeded at the same moment, so ordering by creation time alone fell back to alphabetical.
- **The link picker's field is labelled "Link type".** "This item" clashed with other names on the item screen.
- **`projectHasTimeline` answers false instead of refusing**, like `projectHasBacklog`. It is checked on its own in the project matrix.

## Migrations

| Migration | Contents |
|---|---|
| `0015_hierarchy_links_timeline` | `link_types` and `work_item_links` (unique per type and pair, indexes on both ends, no self links). `epic` in the level check. `parent`, `link` and `startDate` in the history field check. `work_items.start_date` with the start-on-or-before-due check. Generated. |
| `0016_epic_level_and_link_type_seeds` | Built-in Epic types move to the `epic` level, and the four link types are seeded for existing organizations. Custom (`drizzle-kit generate --custom`). `ensureOrganization` seeds the link types for new organizations, and a test checks the two agree. |

Reviewed and applied to the development database with `npm run db:migrate`. `phase-9-upgrade.test.ts` applies them over Phase 8 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; `/projects/[key]/timeline` is listed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm run test:unit` | 472 passed (26 files) |
| `npm run test:integration` | 2,165 passed (26 files) |
| `npm run test:e2e` with `CI=1` against the production build | 57 passed, none flaky |
| `npm run test:e2e` against `next dev` | **Not clean.** Run 1: 48 passed, 1 failed (the page-list check, before I added the timeline route; then fixed), 8 didn't run. Run 2: every spec stopped at sign-in with the stale `.next/dev` reload loop. Run 3, after deleting `.next/dev`: 53 passed, 1 failed, 3 didn't run. The failure was `backlog.spec.ts`'s live check: a second browser didn't show a planned row within 2 seconds. A retry of the backlog and timeline specs then hit the sign-in loop again. Against the production build, the same backlog test passed in the full run and again in a separate run with the timeline spec (11 passed). I believe it is the dev server's slowness, but I haven't proven it |
| `db:generate` | No changes; migrations reviewed |
| Permission matrix | `item-matrix.test.ts`, 1,192 tests, up from 902. It now covers `setItemEpic`, `addChildToEpic`, `listItemLinks`, `findLinkTargets`, `addItemLink`, `removeItemLink`, `getTimeline`, `getTimelineRow` and `setItemDates` for every kind of actor, and the same commands on a restricted item. The exact hidden-versus-missing comparison now includes these commands, plus the epic and child arguments of `setItemEpic` and `addChildToEpic` and both ends of `addItemLink`. The timeline one-row read joins the one-card and one-row comparison. `project-matrix.test.ts` checks the sidebar's timeline answer for every kind of actor |
| Rules broken on purpose | Removing the visibility filter from the timeline's child rows failed 1 test, the timeline test in `hierarchy-links-timeline.test.ts`, and **not** the permission matrix. The matrix project has no epics, so its restricted item is never an epic's child. I restored the file from a copy and compared the two byte for byte |
| Names in audit, outbox, jobs and logs | After the production-build run of the timeline and backlog specs: 13 audit rows, 0 outbox rows, 0 job rows and 30 history rows. None held a summary or key the tests typed. The new code writes no logs |
| Theme tokens | No new tokens or raw colors. Bars use `accent` and `accent-soft`, clash lines `danger`, and other lines `muted`. The dates dialog's backdrop uses `black/40`, as the sidebar drawer does |
| Atlassian names, icons, colors or copy | None in `src/`. The sidebar icon is Lucide's `CalendarRange` |
| Rules in `CLAUDE.md` | No `process.env`, Drizzle or `@/db` imports in `src/app` pages or `src/components` |
| Secrets | None in the changed and new files. The browser spec uses the shared test password, as every spec does |
| CI | Passed on `fc6f531` |

## Tests executed

- **Unit:**
  - `item-rules.test.ts` (+7):
    - Epic at the epic level;
    - which parent each level may have, including an epic in another project and a subtask under an epic;
    - type changes across the epic level;
    - start and due date order;
    - the four link types;
    - symmetric storage and phrases from each end;
    - progress percentages and wording.
  - `timeline-rules.test.ts` (15, new):
    - the address (zoom, open epics, done, caps and bad values);
    - day arithmetic and range;
    - bars, markers and none at each width;
    - dragging (move, either end stopping at the other);
    - snapping;
    - clashes, including one-date and no-date items;
    - week, month and quarter marks.
  - `sprint-rules.test.ts`: the backlog's epic filter in the address.
- **Integration:**
  - `hierarchy-links-timeline.test.ts` (15 tests, new):
    - **Epic parents:** what may be an epic's child, with history.
    - **Epic rules:** types stay within their level; epics can't be planned into sprints.
    - **Setting an epic:** set, change and clear, with conflicts and history; viewers refused.
    - **Hidden epics:** shown as none, conflicts give none, and naming one is refused the same as a missing one, even when it is the current epic.
    - **Adding children:** an existing item by key; subtasks, other projects and hidden items refused.
    - **Progress:** by Done and by estimate, leaving out subtasks and hidden children.
    - **Links from both ends:** read both ways, with history on both and the version bump on one.
    - **Symmetric links and refusals:** a symmetric link is stored once; self links, unknown types and viewers are refused.
    - **Hidden ends:** links, history rows and search results whose other end is hidden are left out, and adding or removing such a link is refused the same as a missing one.
    - **The 500-link cap:** with hidden links counted.
    - **Dates:** order rules on create, edit and `setItemDates`, with conflicts and history.
    - **The timeline:** epics, Done epics on request, expanded children, dependencies between shown rows only. The one-row read agrees with the full read, and is empty for hidden, missing and filtered-out items.
    - **Sidebar:** the timeline is offered only to projects with an epic type.
    - **Board epics:** card epics, hidden epics shown as none, and lane progress.
    - **Backlog epics:** the epic filter, with hidden epics counted as none, and the epics panel.
  - Live hub (3 new tests):
    - an epic's screens hear children joining and leaving, and nothing of a hidden child;
    - a link reaches readers of each end that they can view;
    - restricting a linked item notifies the other end's screen with its own ID.
  - Upgrade (`phase-9-upgrade.test.ts`): Phase 8 migrations and data, then Phase 9.
    - Epic moves to its level, and a custom standard type stays standard.
    - A legacy subtask under an epic still reads.
    - Link types are seeded.
    - Start dates are empty and history is unchanged.
    - The new checks hold.
  - The seed test checks that the link-type seeds match the rules. The table list includes the two new tables.
- **Browser (`timeline.spec.ts`, 6 tests):**
  - **Progress:** a lead creates an epic and two stories from it. A member moves one to Done, and the lead's open epic screen shows "1 of 2 items done" live.
  - **Links:** a member links one story as blocking the other through the picker. A second browser on the other story sees "is blocked by" live.
  - **The timeline:**
    - opened from the sidebar;
    - dates set through "Edit dates";
    - the epic expanded;
    - the clash shown in words and as a red line;
    - axe passes;
    - dragging a bar 11 days clears the clash, and the item screen shows the new dates;
    - axe passes in dark mode on the timeline and the epic screen.
  - **Restriction:** a member restricts a story. Another person's open timeline loses its row and line, and their open screen of the other story loses the link.
  - **Board and backlog:** epic lanes on the board; the backlog's epics panel and its "No epic" filter; axe passes.
  - **Phone:** at 320 px there is no sideways scroll, dates are edited from the row menu, and axe passes.
- **Accessibility:** `look-and-feel.spec.ts` includes the timeline in its every-screen axe check in both modes and in its 320 px list. `accounts.spec.ts` lists it as needing sign-in.

## Not tested

- In a browser:
  - "Show more" on an epic with over 100 children;
  - Weeks and Quarters zoom (the layout rules are unit tested);
  - adding an epic type on the admin screen;
  - creating an item with an epic chosen in the create form (covered by integration tests through `createItem`).
- Dragging a bar's ends in a browser. Moving a whole bar is tested; the end rules are unit tested.
- Keyboard use of the timeline beyond the row menu and the dates dialog. Bars aren't focusable by design (D15).
- Two people dragging the same bar at once. The shown-value conflict is tested in integration.

## Remaining issues

- **Dev browser runs.** The `next dev` browser runs weren't clean (see Validation results). The stale `.next/dev` sign-in loop appeared twice in this phase, and one backlog live check timed out on `next dev` but passed against the production build.
- **The matrix and epic children.** The permission matrix doesn't catch a missing visibility filter on epic children, because its project has no epics. Adding an epic and a restricted child to the matrix project would close that gap. That project's list-versus-backlog checks would need to allow for epics, which the backlog leaves out. I can do that if you want.
- Carried over: running one spec alone against a cold `next dev` can time out in `beforeAll`.

## Files

**New:**
- **Modules:** `hierarchy.ts`, `links.ts`, `timeline.ts`, `timeline-rules.ts`.
- **App:** `timeline-actions.ts`, the timeline page.
- **Components:** `timeline-view.tsx`, `item-links.tsx`, `epic-chip.tsx`.
- **Migrations:** `0015`, `0016` and their snapshots.
- **Tests:** `timeline-rules.test.ts`, `hierarchy-links-timeline.test.ts`, `phase-9-upgrade.test.ts`, `timeline.spec.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Rules and schema:** item rules, the work-items schema.
- **Modules:** work items, restrictions, boards and board rules, sprints and sprint rules, `plan-items`, projects, item access, organization seed.
- **App and components:** page data, the item screen, its fields and history, the create form and page, the board and backlog views, the sidebar and page frame, the admin item-types page.
- **Docs:** `docs/accepted-risks.md`.
- **Tests:** the matrix, live-hub, seed and look-and-feel tests named above.

`git status` lists them all.
