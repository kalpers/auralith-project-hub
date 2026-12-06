# Phase 13: Notifications and Watching Implementation Plan

**Status: approved by the owner as recommended, 2026-12-05 (C1 to C5 and D1 to D29).**

## Purpose

Add area 11:

- watching items, automatically for the reporter, assignee and anyone who comments, which each person can turn off, and by hand for anyone who can view an item (11.1);
- notices for: assigned to me, mentioned, comments, status changes and field changes on watched items, due date tomorrow, sprint started or completed, and access requests (11.2);
- notices in the app always, and by email when SMTP is set up, with per-person choices by event, with access rechecked before anything is shown or sent (11.3);
- several changes by one person to one item within 2 minutes become one notice (11.4).

It also settles what earlier phases left here: mentions in descriptions (Phase 5 C3), long text fields (Phase 10) and comments (Phase 12 C1); commenters watching (Phase 12 C1); sprint notices (Phase 8 C3); and moving the two item notices off account notices (Phase 5 C5).

Digests and chat integrations are Later (area 11).

The Roadmap doesn't mark this phase "port". The Knowledge Hub's notifications (its Phase 9) solved the same problems, so this plan adapts its pieces, listed under "Adapted from the Knowledge Hub".

## Starting state, checked 2026-12-05

- `main` at `a60169c`, working tree clean. Phase 12 accepted. Migrations `0000` to `0020`.
- No notifications, watches or preferences. No watch button on the item screen.
- `account_notices` (Phase 2) holds seven kinds and shows them on Home under "Security notices" until dismissed, with an email through the outbox (`account.notice-created`) when email is on. Two of them are about items, `item_restriction_removed` (12.6) and `item_access_requested` (12.7), and hold no item ID: only the kind. `admin_self_granted` (Phase 4 C2) also lives there.
- Every item change goes through `writeHistory` (`src/modules/work-items/history.ts`), which gives each save one `change_id`. Text fields store the content itself in history, so the description before and after a save, and long text custom field values, are there. `writeHistoryForItems` writes one row per item for mass changes (sprint completion moving items).
- Mentions are stored by person ID in rich text version 2 (descriptions, long text fields, comments). Nobody is notified.
- Comments (`item_comments`) know their author and thread.
- `work_items.due_date` is a calendar date. There is no organization or personal time zone; dates on screen use the browser's zone.
- The outbox worker (`src/infrastructure/background/worker.ts`) runs three loops: account email, jobs, file removals, plus an hourly cleanup. Account email has its own claim so a slow mail server holds up nothing else.
- Live updates: item and project streams only (`/api/live`), opened by the item screen, board and backlog. There is no stream on every screen.
- The app bar's comment says "Later phases add search, create and notifications here."
- `docs/accepted-risks.md`: ADMIN-001 names "Notifications on items (Phase 13)" as a review trigger (C3). ITEMS-001 lists "any new place an item key or number is shown" (C4). DEV-001 is unchanged.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 11.2 lists "sprint started or completed in my projects", but "my projects" isn't defined. 12.4 makes every SBU member a Member of new projects, so everyone who can browse a project would mean the whole SBU for every sprint. | **Tell the people assigned at least one item in the sprint that they can view, when it starts or completes.** Nobody is told of their own start or completion. | The people a sprint changes things for. Telling the whole SBU would teach people to ignore notices. |
| C2 | 11.2 "due date tomorrow" needs a day boundary, but there is no time zone anywhere in the product. | **Add an organization time zone in Organization settings, UTC until an admin sets it, chosen from the IANA list. A reminder goes from 08:00 on the day before the due date in that zone.** A personal time zone can come with profiles (Phase 17) if people ask. | One setting fixes it for an installation in one region, which is most of 10 to 100 people. Without it, a reminder in UTC lands in the evening for the Americas. |
| C3 | ADMIN-001 lists notifications as a review trigger. An organization admin signed in as a user can read the user's notifications, mark them read so they are missed, unwatch items and turn off their emails. | **Keep ADMIN-001, with its scope extended to notifications, watches and notification choices, and no new controls. The security notices stay account notices that can't be switched off (D2).** | Notices show only what the user can already view. The notices that warn a user of the admin's actions stay outside these choices and are always emailed. |
| C4 | ITEMS-001: notices are a new place keys appear. Access requests go to project admins who may not be able to view a restricted item (12.6). | **Keep ITEMS-001 unchanged. A notice shows a key and summary only while the reader can view the item. An access request notice shows the key, and the summary only if the admin can view it, exactly as the Requests list does today (Phase 5 D25).** | Shows nothing the Requests list doesn't already show. |
| C5 | Starting and completing a sprint, and publishing a workflow that moves items to another status, change many items at once. Field-change notices for each item would flood watchers. | **Changes written by `writeHistoryForItems` and `status-moved` (Phase 6 C1) send no item notices. The sprint's own notice (C1) covers starting and completing.** Bulk edit (Phase 14) decides for itself. | One mass action should give one notice, not hundreds. |

## Decisions for the owner

### Watching

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Who can watch? | **Anyone who can view the item, for themselves only. Nobody adds someone else.** Losing access sends nothing but keeps the watch, so it works again if access returns. | 11.1. Adding others is a way to send people noise. |
| D2 | Automatic watching (11.1)? | **Creating an item makes the reporter watch it; being made assignee (on create or later) makes the assignee watch it; adding a comment or reply makes the author watch it. One choice, "Watch items I report, am assigned or comment on", on by default, turns this off for the future.** | 11.1 lists exactly these three. |
| D3 | Unwatching? | **Remembered as muted, so later automatic watching doesn't add it back. Mentions, assignments, due-date reminders and access requests still arrive; only watcher notices (comments, status and field changes) stop.** | Otherwise unwatching a busy item wouldn't last past the next comment. |
| D4 | Who sees who watches? | **The item shows "Watch" or "Watching" and a count of watchers. The names show on the count to anyone who can view the item, active people who can still view it only.** | Teams like to see who follows an item. Names stay within the item's own audience. |
| D5 | Existing items? | **The migration makes active people watch every item they reported, are assigned or commented on. It doesn't check access: a watch gives none, and access is checked at every notice.** | Otherwise every existing item tells nobody. Checking access in a migration would duplicate the permission engine in SQL; it isn't needed, since a watch gives no access. |

### What makes a notice

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D6 | Kinds? | **`assigned`, `mentioned`, `commented`, `changed` (status and field changes on watched items, grouped by D11), `due_soon`, `sprint_started`, `sprint_completed`, `access_requested`, `restriction_removed`.** | 11.2, plus 12.6. |
| D7 | How a change becomes notices? | **The command's transaction writes one outbox event with IDs only: `writeHistory` adds `notifications.item-changed` (the change ID), adding or editing a comment adds `notifications.comment-added` (comment ID and the people newly mentioned), and sprints, access requests and restriction removal add their own. After commit, the worker finds who to tell, checks each person's access and writes their notices in one transaction. Usually within 5 seconds.** | `README.md` 7.4 and `CLAUDE.md`. The command stays fast and does no notice work. |
| D8 | Mentions? | **People mentioned more times after a save than before, in the description, a long text field or a comment. Editing a comment tells only the newly mentioned. A mention of someone who can't view the item tells them nothing.** | Moving text around shouldn't tell anyone twice. Phase 12 D6. |
| D9 | Several reasons at once? | **One notice per person per change, the most specific kind winning: assigned, then mentioned, then commented or changed.** Nobody is told of their own actions. | Less noise. |
| D10 | Which changes count as "field changes"? | **Every history field from a single save, except `status-moved` and mass changes (C5). Status is its own email choice. A notice names the fields changed ("Priority, Due date and 2 more") and, for status, the new status. Never values of the description, text fields or comments.** | 11.2. Values of text fields would copy content into notices and email. |
| D11 | Grouping (11.4)? | **A `changed` or `commented` notice for the same person, item and actor that is unread and was last updated less than 2 minutes before is updated instead of a new one being added. Its email waits 2 minutes from the last change, so it covers the group, and isn't sent if the notice was read first.** | 11.4 exactly. |
| D12 | Due date reminders (C2)? | **The worker checks hourly. An item whose due date is tomorrow in the organization's time zone, after 08:00 there, not in a Done-category status and not already reminded for that date, tells its assignee and its watchers who can view it. A reminder is recorded per item and due date (`item_due_reminders`), so changing the date reminds again. Items are found in batches of 200, one transaction each.** | 11.2. `CLAUDE.md`: work on more than a few hundred items is batched. |
| D13 | Sprint notices (C1)? | **Starting or completing a sprint writes one outbox event. Its assignees who can view one of its items are told: "Sprint 4 started in Web shop".** | 11.2, Phase 8 C3. |
| D14 | Access requests and removed restrictions? | **They become notifications for the same people as today (Phase 5 C5, C6). An access request notice links to the project's Requests for admins, or to the item for the person who set the restriction, and disappears once the request is answered or the reader may no longer answer it. Existing account notices of these two kinds stay until dismissed; no new ones are made. `admin_self_granted` and the four security kinds stay account notices, always emailed.** | Phase 5 C5. Security notices must not be switched off or lost in a list (Knowledge Hub Phase 9 D1). |

### Showing and reading notices

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D15 | When is access checked? | **When the notice is made, when it is listed or counted, when it is opened and before email. A notice about an item the reader can no longer view disappears, and returns if access does.** | 11.3 and `README.md` 6. One filter, used by the list, the count, opening and email. |
| D16 | Where do they show? | **A bell in the app bar on every signed-in screen, with the unread count (99+ above 99), leading to `/notifications`: Unread and All tabs, newest first, 50 at a time with Show more. Each shows who, what, the item key and summary, when, and for comments and mentions a short plain-text excerpt (200 characters).** | 11.3. A page works on phones and screen readers without a new popover component. |
| D17 | Live count? | **The count updates on each screen load. No new stream.** | Only the item, board and backlog hold a live stream. A personal stream on every screen means a connection per open tab for a number. Can be revisited after the load test (Phase 21). |
| D18 | Marking read? | **Opening a notice marks it read, as does "Mark read" and "Mark all read", always by POST. Viewing the item another way doesn't.** | Page loads and link prefetching must not change data. |
| D19 | Kept how long? | **90 days after their last update, deleted by the hourly cleanup. Anonymizing a person deletes their notices, watches and choices.** | Not a permanent record. Matches the Knowledge Hub. |

### Email and choices

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D20 | Per-person choices (11.3)? | **At `/account/notifications`: the automatic watching choice (D2) and an email on or off for each of: assigned, mentioned, comments, status changes, field changes, due tomorrow, sprints, access requests, restriction removed. All on at first except field changes. In-app notices can't be turned off.** | 11.3: in-app always, email by choice. Field changes are the noisiest. |
| D21 | What is in an email? | **Plain text: who, what, the item key and summary, the changed field names, a link to the item and a link to the choices. Never descriptions, comment text or field values. Summary and access are read at sending.** | Email can't be taken back. `CLAUDE.md`: descriptions and comments never leave through side channels. |
| D22 | Email off, or late? | **With SMTP not set up nothing is queued. An email more than 24 hours late is dropped. No unsubscribe link; choices need sign-in.** | Turning email on must not send old mail. `README.md` 1. |
| D23 | Worker? | **Two new loops beside the existing ones: making notices (also due reminders, hourly), and notification email with its own claim.** | A slow mail server must not delay notices or password resets. |
| D24 | Repeats? | **A notice keeps its outbox event ID, unique per person, so a repeated delivery adds nothing. An email can repeat if the server stops while sending.** | Delivery is at least once (Phase 1 D9). |

### Settings, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D25 | Organization time zone (C2)? | **`organizations.time_zone`, an IANA name checked against `Intl.supportedValuesOf("timeZone")`, UTC by default, in Organization settings with `organization.manage`. Audited as `organization.time-zone-changed`. Used only by due date reminders in this phase.** | C2. |
| D26 | Audit? | **Only the time zone change. Watching, reading and choices aren't audited.** No notice text, comment text or summaries in audit, logs or the outbox. | `README.md` 7.9. These are personal actions. |
| D27 | Live events? | **Watching sends none. Notices send none (D17).** | No other screen shows watchers live. |
| D28 | Migration? | **One generated migration: `notifications`, `item_watches`, `notification_preferences`, `item_due_reminders`, `organizations.time_zone`. A custom migration fills `item_watches` for existing items (D5). Tested over Phase 12 data.** | `CLAUDE.md`. |
| D29 | New packages? | **None.** | Nothing needs one. |

## Adapted from the Knowledge Hub

| Knowledge Hub file | Here | Changes |
|---|---|---|
| `src/db/schema/notifications.ts` | `src/db/schema/notifications.ts` | Items instead of pages; item watches only (no space watching); this product's kinds and email choices; `item_due_reminders` |
| `src/modules/notifications/notification-events.ts`, `announce.ts`, `announce-comment.ts` | Same names | Recipients from history changes, comments, sprints and requests; grouping by person, item and actor within 2 minutes instead of by version; access through `itemAccess` |
| `visible.ts` | `visible.ts` | Item access and the access request rule from `requireAnswerable` (Phase 5 C6) |
| `notifications.ts`, `watching.ts`, `auto-watch.ts`, `preferences.ts` | Same names | Items; muted watches as there |
| `notification-emails.ts`, `notification-text.ts` | Same names | This product's text, written fresh; changed field names; no share notes |
| `src/app/notifications/`, `src/app/account/notifications/` | Same paths | Rebuilt on Phase 3's shared components and tokens; Unread and All tabs |

**Left out:** sharing a page with people (no such feature here), space watching, published-version grouping, tasks, verification reminders, share notes.

## Tables

| Table | Purpose |
|---|---|
| `notifications` | Organization, person, kind, item (or project for sprint kinds), actor, comment (for comments and mentions in them), access request, sprint, changed fields and whether status changed (for `changed`), source outbox event (unique per person), read at, email due at, created and updated at |
| `item_watches` | Organization, person, item, state (`watching` or `muted`), created at; unique per person and item |
| `notification_preferences` | Organization, person (unique), automatic watching, one email choice per D20 group. No row means the defaults |
| `item_due_reminders` | Organization, item, due date reminded for; unique per item and date |

Also `organizations.time_zone`.

## Rules

- A notice is shown, counted, opened or emailed only while its reader can view its item (or, for an access request, may answer it, or for a sprint, can view one of its items). The same filter serves all four.
- Notices, watches and choices belong to one person. Another person's notice or a hidden item's watch answers exactly as a missing one.
- Outbox payloads hold IDs only. Description, comment and field text never reach notices' stored fields, email, audit or logs; the in-app excerpt is read from the comment at display time.
- Commands write only the outbox event; notice work runs after commit, one transaction per event, no network calls inside.

## In scope

1. Watching: manual, automatic, muted, watcher count and names, the backfill (D1 to D5).
2. Notice creation from item changes, mentions, comments, sprints, access requests and removed restrictions, with grouping (D6 to D11, D13, D14, C5).
3. Due date reminders and the organization time zone (D12, D25, C2).
4. The bell, `/notifications`, reading and retention (D15 to D19).
5. Email choices, email delivery and the worker loops (D20 to D24).
6. Audit, migration, ADMIN-001 update (D26 to D28, C3).

## Out of scope

Digests and chat integrations (area 11 Later); notices for bulk edit (Phase 14) and for releases (Phase 15); watched items on Home (Phase 17); filter subscriptions by email (8.x Later); notices about moved, cloned, trashed or deleted items (Phase 18; notices about a trashed item will hide with it); a personal time zone; a live unread count (D17).

## Tests

- **Unit:** newly mentioned people between two rich text documents (descriptions, long text, comments); reason precedence (D9); which history fields count and which are left out (D10, C5); grouping window (D11); "due tomorrow" across time zones, 08:00 and date-line edges; changed-field text ("and 2 more"); notice and email text, including names with control characters; email choice per kind; time zone validation.
- **Integration:**
  - watching: watch, unwatch (muted), automatic watching on create, assign and comment, the "off" choice, a muted watch not re-added, count and names limited to people who can view;
  - notices: each kind made for the right people and not for the actor; mentions only for the newly mentioned and only those who can view; grouping within 2 minutes and a new notice after it or after reading; sprint start and complete to assignees; access request and restriction removed moved off account notices; a repeated outbox event adds nothing;
  - access: a restricted item's notices disappear from list, count, open and email, and return when access returns; another person's notice is missing; an access request notice disappears once answered;
  - due dates: reminded once per date, again after the date changes, not when Done, not for people who can't view, batching;
  - email: sent per choice, not after reading, not when late, not without SMTP, never with description or comment text;
  - retention and anonymizing;
  - upgrade over Phase 12 data: watches backfilled, existing account notices intact, checks hold.
- **Permission matrix:** every new read (list, count, open, watch state, watcher names) and command (watch, unwatch, mark read, mark all read, choices, time zone) for every existing actor, on the open and restricted item and its subtask, hidden and missing compared exactly.
- **No text where it mustn't be:** after the browser run, audit, outbox, jobs, notices and logs hold no description, comment or field text.
- **Browser:** one person comments with a mention and another sees the bell count and the notice after a reload, opens it and lands on the comment; watch and unwatch; assignment notice; grouped field changes; restriction hides a notice; email choices saved; time zone set; axe on the bell, `/notifications` and the choices in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migrations reviewed and applied over Phase 12 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No descriptions, comment text, field values or secrets in audit, outbox, notices, email, logs or the repository
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 13? |
|---|---|
| `next dev` timing near the 2-second live limit on the item screen (Phases 10 to 12) | No; reported as runs come out |
| Archived projects should refuse attachment, comment and work log changes | No; no archiving yet. Watching an archived project's items stays allowed when it comes (watching changes no content) |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-13-Completion-Report.md`, with the same sections as before.
