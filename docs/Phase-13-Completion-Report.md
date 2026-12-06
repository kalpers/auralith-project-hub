# Phase 13 Completion Report

**Status: accepted by the owner on 2026-12-05 (`53db4fa`, CI passed).**

## Summary

People can now watch items and get notifications (area 11).

- **Watching (11.1, D1 to D5).**
  - An item's Details panel shows "Watch" or "Stop watching", the number of watchers and, when that number is opened, their names. The names are limited to active people who can still view the item, 200 at most, plus "and N more".
  - People watch automatically when they create an item, are made its assignee (on create or later) or comment on it. One choice, "Watch items I report, am assigned or comment on", on by default, turns this off for the future.
  - Stopping is remembered as muted, so later automatic watching doesn't add the item back. Watcher notices stop; mentions, assignments, due reminders and access requests still arrive.
  - The migration makes active reporters, assignees and comment authors watch existing items.
- **Notices (11.2, D6 to D14).**
  - The kinds are assigned, mentioned, commented, changed (status and field changes on watched items), due tomorrow, sprint started, sprint completed, access requested and restriction removed.
  - Each command writes one outbox event with IDs only, in its own transaction. The worker turns it into notices after commit and checks access for each person.
  - Each person gets one notice per change: assigned, then mentioned, then the watcher kind. Nobody is told of their own actions.
  - Mentions count only for people mentioned more times than before, in the description, a long text field or a comment. Editing a comment tells only the newly mentioned.
  - One person's `changed` or `commented` notices on one item within 2 minutes merge into one while unread. Its email waits until 2 minutes after the last change.
  - Workflow moves and sprint completion's item moves send no item notices (C5). The sprint's own notice goes to the assignees of its items and their subtasks (C1).
  - Access requests and removed restrictions are notifications now, for the same people as before. Existing account notices of those two kinds stay until dismissed.
  - Due reminders: the worker checks hourly. From 08:00 the day before, in the organization's time zone, an item due tomorrow that isn't Done tells its assignee and the watchers who can view it, once per due date, 200 items per transaction.
- **Reading (11.3, D15 to D19).**
  - A bell in the app bar on every signed-in screen shows the unread count, "99+" above 99, updated on each screen load (D17).
  - `/notifications` has Unread and All tabs, newest first, 50 at a time with Show more. For comments and mentions, a plain-text excerpt of up to 200 characters shows.
  - Opening a notice marks it read and goes to the item, the comment (`#comment-<id>`), the project for a sprint, or the project's Requests for an admin's access request. Opening, "Mark read" and "Mark all read" are POST requests.
  - Access is checked when a notice is made, listed, counted, opened and emailed. A notice about an item the reader can no longer view disappears, and comes back if access does.
  - Notices are kept 90 days. Anonymizing a person deletes their notices, watches and choices.
- **Email (11.3, D20 to D24).** `/account/notifications` holds an email on or off for each of nine events, all on at first except field changes.
  - Emails are plain text: who, what, the item key and summary, the changed field names, and links to the item and the choices. They never include descriptions, comment text or field values.
  - With SMTP not set up, nothing is queued. An email more than 24 hours late is dropped.
  - A failed send is retried, and a notice read before its email goes stops it.
- **Organization time zone (C2, D25).** Organization settings has a "Time zone" choice (UTC by default), audited as `organization.time-zone-changed`. Only due reminders use it.

C1 to C5 and D1 to D29 were built as approved on 2026-12-05. ADMIN-001 now covers notifications, watches and notification choices (C3). Details decided while building are listed under Architectural decisions.

## Adapted from the Knowledge Hub

| Knowledge Hub | Here | Changes |
|---|---|---|
| `src/db/schema/notifications.ts` | Same path | Items instead of pages, item watches only, this product's kinds and email choices, `item_due_reminders` |
| `notification-events.ts`, `announce.ts`, `announce-comment.ts` | `notification-events.ts`, `announce.ts` | Recipients from history, comments, sprints and requests; grouping by person, item, actor and kind within 2 minutes; access through `holdsOnItem` and `holdsOnProject`. Comment notices live in `announce.ts` |
| `visible.ts` | Same name | Item access, and the access request rule from Phase 5 C6 |
| `notifications.ts`, `watching.ts`, `auto-watch.ts`, `preferences.ts` | `notifications.ts`, `watching.ts`, `preferences.ts` | Items, with muted watches as there. Automatic watching lives in `watching.ts` |
| `notification-emails.ts`, `notification-text.ts` | Same names | This product's text, written fresh; changed field names; no share notes |
| `src/app/notifications/`, `src/app/account/notifications/` | Same paths | Rebuilt on Phase 3's shared components and tokens; Unread and All tabs |

New here: `notification-rules.ts` (pure rules: mentions, changed fields, reasons, email choices, time zones and reminder dates) and `notification-kinds.ts`.

Left out, as planned: sharing a page, space watching, version grouping, tasks, verification reminders and share notes.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1, Versity S3 Gateway v1.11.0. No new packages (D29).

## Policies

- **Visibility (README 6).** One SQL filter, `visibleTo` in `visible.ts`, serves the list, the count, opening, marking read and email.
  - Item notices need "browse" on the item.
  - Sprint notices need "browse" on the project.
  - An access request notice needs the request to be open and its requester still unable to view the item. The reader must be a project admin or the person who set the restriction and still holds "edit items".
  - A comment notice also needs the comment to exist and not be deleted.
  - Another person's notice, a hidden one and a missing one all give "not found".
- **Permissions.** Watching and unwatching need "browse" on the item, through `requireItemPermission`. A person's own notices and choices need only a signed-in session. The time zone needs `organization.manage-settings`, with the rest of Organization settings.
- **No content leaves.** Notices store IDs, kinds, field keys and a due date, never text. Summaries and comment excerpts are read when shown, and only if the reader can view the item. Outbox events carry IDs only. Nothing new is logged. Only the time zone change is audited (D26).
- **Live updates (D27).** Watching and notices send no live events. The unread count updates on each screen load.

## Architectural decisions

- **`writeHistory` takes a fourth argument** with the assignee and the newly mentioned people, worked out from the history entries themselves. `false` sends no notice. The workflow's status moves and an admin's restriction removal pass `false`: the reporter's own "restriction removed" notice covers the latter, so they don't also get "changed". `writeHistoryForItems` sends none (C5).
- **Mentions on create** are read from the description and the stored long text field values. On updates they come from each history entry's before and after.
- **Grouping** takes a transaction-level advisory lock per item, so two deliveries for one item can't make two open notices. Each merge queues a new email event with a 2-minute delay. Earlier events find the email not due yet and do nothing.
- **Email delivery** locks the notice, sends, and clears `email_due_at` only if no merge moved it meanwhile. A failed send leaves it set, and the outbox retries.
- **Sprint completion** records its assignees before items move. The worker also counts items that history shows moved out of the sprint.
- **`holdsOnProject`** now also takes the project ID as SQL, so `visibleTo` can check sprint notices in one query.
- **`requestItemAccess` and `removeRestrictionAsAdmin`** no longer take `emailEnabled`: the notification worker decides on email.
- **Preferences are validated after the session check**, so a caller without a session learns nothing about their shape. Invalid input is `validation_failed`.
- **The time zone permission** is `organization.manage-settings`, the one Organization settings already used. The plan said `organization.manage`, which doesn't exist.
- **Comment anchors.** Each comment has `id="comment-<id>"`. Opening a mention or comment notice lands on it when the comment is on the first page of the Comments tab, which is the default tab. A comment further back needs Show more first.

## Migrations

| Migration | Contents |
|---|---|
| `0021_notifications_watching` | `notifications`: organization, person, kind (checked), project, item, sprint, actor (required except for due reminders), comment (required for `commented`), access request (required for `access_requested`), field keys (an array of at most 20), due date (required for `due_soon` only), source event ID (unique per person), read at, email due at, created and updated at. A target check: item kinds need an item, sprint kinds a sprint. A unique `due_soon` per person, item and date. Indexes for unread, listing and email. `item_watches`: unique per person and item, `watching` or `muted`. `notification_preferences`: one row per person, automatic watching and nine email booleans with the D20 defaults. `item_due_reminders`: unique per item and due date. `organizations.time_zone`, 1 to 64 characters, `UTC` by default. Generated. |
| `0022_watch_existing_items` | Watches for active reporters, assignees and comment authors of existing items (D5), ignoring repeats. Custom SQL from `drizzle-kit generate --custom`. |

Reviewed and applied to the development database with `npm run db:migrate`. `phase-13-upgrade.test.ts` applies them over Phase 12 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed (532 packages). It reports the 4 moderate findings in the `esbuild` chain of development tools that DEV-001 already covers. Unit tests pass again on the fresh install |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Licenses of everything installed for production | Unchanged from Phase 12: no packages added or updated. MIT, Apache-2.0, ISC, BSD-3-Clause, 0BSD, MIT-0, Unlicense, CC-BY-4.0 for `caniuse-lite`'s data, and `sharp`'s LGPL-3.0 platform binaries that come with Next.js. All compatible with AGPL-3.0 |
| `npm run test:unit` | 647 passed (31 files) |
| `npm run test:integration` | **3,354 passed and 1 skipped (35 files)**, as the runtime role, in the final run after the last change. Earlier runs are listed below |
| `npm run test:e2e` with `CI=1` against the production build | **98 passed** (12 specs), none flaky, after the last source change |
| `npm run test:e2e` against `next dev` | **Not clean.** First full run after deleting `.next/dev`: 79 passed, 3 failed, 16 not run (later tests in the same serial specs). One failure was mine: `work-items.spec.ts` found "Ben Bauer" twice in the Details panel, because the watcher list shows the reporter. Fixed by looking for the reporter's own field. The other two were the known 2-second live checks: Phase 10's field removal and Phase 11's attachment list. Rerunning the three specs: the fixed check passed; Phase 10's field removal, Phase 11's pasted image and Phase 5's priority check failed against the 2-second limit. `notifications.spec.ts` passed all 10 tests on its own after a cold start failed in `beforeAll`, as single specs did before |
| `db:generate` | No changes; both migrations reviewed |
| Permission matrix | `item-matrix.test.ts` has 2,269 tests, up from 2,039. Watch and unwatch on the open item, the restricted item and a restricted item's subtask. Listing, counting, marking all read, and reading and saving choices for every actor. Opening and marking read the setter's notices about the open and the restricted item: their recipient only, everyone else "not found". The hidden-versus-missing comparison adds watch, unwatch, and opening or marking read someone's notice about the restricted item. The coverage test lists the new helpers without their own check (`sprintAssignees`, `autoWatch`, `readItemWatch`, `loadPreferences`, `deleteOldNotifications`), which run inside checked commands or the worker. `permission-matrix.test.ts` adds the time zone change for every organization actor |
| Screens and access | Two new pages, `/notifications` and `/account/notifications`, both signed-in only and showing only the reader's own data. Both were added to `accounts.spec.ts`'s page list and `look-and-feel.spec.ts`'s screen lists, and pass |
| Text in audit, outbox, jobs, notices and logs | After the production-build browser run: 118 audit rows, 76 outbox rows (64 `notifications.item-changed`, 8 `notifications.comment-added`, 1 `notifications.access-requested`, 3 `files.object-released`), 1 job row, 15 notifications and 2 account notices. None held any of the run's comment, description or summary words, which were present in 2 comment and 2 item rows as a control. Outbox payloads hold IDs and empty mention lists only. The web server's output from the run holds none of them either. Integration tests check outbox payloads and emails the same way, and that the time zone's audit row holds only the two zone names |
| Theme tokens | No new tokens or raw colors; the raw-color unit test passes. The bell's badge uses `bg-accent` and `text-on-accent` |
| Atlassian names, icons, colors or copy | None in `src/`. The bell is Lucide's `Bell` |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, and no Drizzle or `@/db` imports in `src/components`. Server actions only call modules |
| Secrets | None in the changed and new files |
| CI | Not run: the owner pushes |

### Integration runs

- **First full run, before the matrix additions:** 3,093 passed, 3 failed, 1 skipped. The three failures were mine: the seed test's table list, the matrix's coverage list, and the duplicate "changed" notice on an admin's restriction removal. All three are fixed.
- **Second full run, after adding to the matrix:** 3,352 passed, 2 failed, 1 skipped. Both failures were in the matrix's board and backlog check. The new restricted subtask had a parent in the running sprint, so it showed on the board but not as a backlog row. The subtask now has its own restricted parent outside the sprint. The four permission files then passed in full: 2,951 tests.
- **Final full run:** 3,354 passed, 1 skipped, none failed (35 files).

The skipped test is the real-ClamAV check, which runs only with `CLAMAV_HOST` (Phase 11).

## Tests executed

- **Unit, `notification-rules.test.ts` (new, 17 tests):** mentions counted anywhere in a document; only people mentioned more often count; changed fields, leaving out creation and workflow moves, merged up to 20; field names in text, "and 2 more"; reason precedence and muted watchers; email choice per kind and defaults; time zones, local day and hour, 08:00 the day before in UTC, Berlin and Auckland, month, year and leap days; one-line text cut on character boundaries; notice and email text, including names with line breaks and an admin's key-only access request.
- **Integration, `notifications.test.ts` (new, 19 tests):**
  - **Watching:** automatic as reporter, assignee and commenter; unwatching remembered; the automatic choice turned off; watcher names limited to people who can view the item; a hidden item's watch refused as a missing one.
  - **Changes:** the assignee told, not the actor; grouping within 2 minutes, including a status change, and a new notice after the window or after reading; mentions in descriptions and comments, edits telling only the newly mentioned, people who can't view told nothing; a deleted comment's notice hidden; a repeated event adding nothing; no item notices from workflow moves or sprint completion.
  - **Sprints:** assignees told of start and completion, not the person who did it, nor assignees who can't view their items.
  - **Reading:** only the reader's own notices, about what they can view; a restricted item's notices hidden from list, count and opening, and back when access returns; hidden and missing the same; mark read and mark all read; signed-out callers refused; paging at 50 and the count stopping at 100.
  - **Access requests:** an admin sees the key without the summary; the notice disappears once answered.
  - **Due reminders:** once per due date, again after the date changes, not for Done items, nobody who can't view; 450 items in batches; the organization's time zone, set by an admin and audited.
  - **Email:** per choice, field changes off by default; never the description, comment text or summary words beyond the subject; nothing twice; not after reading; not when late; nothing queued with email off; outbox payloads without text.
  - **Preferences, retention and anonymizing:** defaults until saved; 90-day deletion; a person's notices, watches and choices removed when anonymized.
- **Changed integration tests:** `work-items.test.ts` now expects the restriction-removed and access-requested notices as notifications from IDs-only outbox events.
- **Upgrade (`phase-13-upgrade.test.ts`, new):** Phase 12 migrations and data, then Phase 13. Items, comments and account notices are unchanged, and the organization's time zone is UTC. Watches are added for the active reporter, assignee and commenter, once each, and for nobody inactive. The new tables are otherwise empty, and every new check refuses what it should.
- **Permission matrices:** see Validation results. The seed test's table list includes the four new tables.
- **Browser (`notifications.spec.ts`, new, 10 tests):** the reporter watches their item and another member starts watching, with the names. A comment with a mention shows on the bell after a reload as "1 unread", and as one notice with its excerpt. Opening it lands on the comment and clears the count. Two priority changes make one "changed" notice; Mark all read; an assignment notice. After unwatching, a change tells nothing. A restriction removes the item's notices from All. Email choices are saved and kept. An admin sets the time zone. axe passes on the item with watchers, `/notifications`, the choices and Organization settings, in light and dark mode, and at 320 px without sideways scrolling. The test web server has no worker, so `tests/helpers/deliver-notices.ts` makes waiting notices as the worker would.
- **Older browser specs updated:** `accounts` and `look-and-feel` list the two new pages; `work-items` looks for the reporter's own field in the Details panel.

## Not tested

- Real SMTP delivery. Integration tests use a fake mailer, as earlier phases did.
- The hourly worker loops themselves. Integration and browser tests call the same handlers and `remindDueItems` directly.
- Due reminders, sprint notices and access request notices in a browser. Integration covers them.
- An email waiting the 2-minute grouping delay in real time. Tests move the due time forward.

## Remaining issues

- **`next dev` timing.** The item screen now also loads the watch state, and every signed-in screen loads the unread count. On `next dev`, 2-second live checks from Phases 5, 10 and 11 failed in this phase's runs, as some did in Phases 10 to 12. Against the production build every check passed. I kept the 2-second rule rather than loosen it for dev.
- **Comment anchors past the first page.** A notice about an older comment opens the item, but the comment shows only after Show more. A later change could open the page that holds it.
- **Names in the plan.** The plan's `organization.manage` is `organization.manage-settings` here. `announce-comment.ts` and `auto-watch.ts` became parts of `announce.ts` and `watching.ts`. There are two migrations: one generated and one custom.
- **The unread count isn't live (D17).** It can be revisited after the load test (Phase 21).
- Carried over: the stale `.next/dev` sign-in loop and cold `next dev` `beforeAll` timeouts on single specs, the backlog's "Open the full form" not carrying the sprint, and archived projects, which don't exist yet.

## Files

**New:**
- **Schema and migrations:** `src/db/schema/notifications.ts`; `0021_notifications_watching.sql`, `0022_watch_existing_items.sql` and their snapshots.
- **Modules:** `src/modules/notifications/` (`notification-kinds.ts`, `notification-rules.ts`, `notification-events.ts`, `notification-text.ts`, `notification-emails.ts`, `announce.ts`, `visible.ts`, `notifications.ts`, `watching.ts`, `preferences.ts`).
- **Pages and components:** `src/app/notifications/` (`page.tsx`, `actions.ts`), `src/app/account/notifications/page.tsx`, `src/components/item-watch.tsx`.
- **Tests:** `notification-rules.test.ts`, `tests/integration/notifications/notifications.test.ts`, `phase-13-upgrade.test.ts`, `tests/e2e/notifications.spec.ts`, `tests/helpers/notifications.ts`, `tests/helpers/deliver-notices.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Schema:** organizations (time zone), the schema index, the migration journal, audit event definitions (`organization.time-zone-changed`).
- **Modules:** history, work items, comments, sprints and sprint completion, access requests, restrictions, the workflow status move job, `project-access.ts`, organization settings and users (anonymizing), the notice kinds' comment, the worker.
- **Pages:** the app bar and signed-in page (the bell), `page-data.ts`, the item screen (watching), item comments (anchors), item actions, account, Organization settings and admin actions.
- **Tests:** both permission matrices, the seed test, `work-items.test.ts`, and the browser specs listed under Tests executed.
- **Docs:** `accepted-risks.md` (ADMIN-001, C3).

`git status` lists them all.
