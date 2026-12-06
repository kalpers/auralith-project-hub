# Phase 12: Comments, Activity and Time Tracking Implementation Plan

**Status: approved by the owner as recommended, 2026-12-05 (C1 to C4 and D1 to D23).**

## Purpose

Add area 9 on the item screen:

- comments with the rich editor, replies, mentions and emoji reactions (9.1);
- authors edit or delete their own comments, marked edited, and project admins delete any, audited (9.2);
- the item's activity: comments, history and work logs, together or separately (9.4), over the history Phase 5 already keeps (9.3);
- time tracking: original estimate, time spent and time remaining, with work logged by anyone with "log work", with a date and a note (9.5).

Comment visibility limited to a role (9.6) is Later. Notices about comments and mentions, and watching people who comment (11.1, 11.2), are Phase 13.

The Roadmap doesn't mark this phase "port". It adapts two small, proven pieces of the Knowledge Hub's comments (reactions and the emoji picker), listed under "Adapted from the Knowledge Hub".

## Starting state, checked 2026-12-05

- `main` at `a8c312f`. Phase 11 accepted. The working tree has one change of the owner's: the Phase 11 report's status line, marked accepted. I leave it alone.
- Migrations `0000` to `0018`. No comments, reactions or work logs.
- Rich text is schema version 2 (`src/modules/work-items/content.ts`) with mentions (stored by person ID, shown by current name) and images (attachments of the same item). Phase 11 C1 settled that comments use version 2, with images attached to the item the same way.
- `work_item_history` is append-only by trigger and the runtime role's grants (`APPEND_ONLY_FOR_RUNTIME` in `src/db/roles.ts`). The item screen shows it as a "History" section, newest first, up to 500 rows (Phase 5 report).
- The permissions `items.comment` (Member default; the only one Viewer may be given) and `items.log-work` (Member default) exist since Phase 4 and nothing enforces them yet. `project.administer` exists.
- `work_items.estimate` is in the project's unit, points or hours (Phase 8 D14, D15). Phase 8 C1 promised that this plan would make it the original estimate in an hours project, so there is never a second one (C2).
- People pickers: `findProjectPeople` (mentions, restriction) needs `items.edit` or `items.create` and searches people who can browse the project.
- Live updates: item changes `created`, `updated` and `restricted`, IDs only, sent on commit and rechecked per reader.
- `docs/accepted-risks.md`: ADMIN-001 names comments (Phases 12 and 13) as a review trigger (C3). ITEMS-001 isn't triggered: comments and work logs show no item key besides their own item's. DEV-001 is unchanged.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 9.1 has mentions, and 11.2 sends a notice when someone is mentioned, but notifications are Phase 13. 11.1 makes anyone who comments a watcher, also Phase 13. | **Mentions in comments are stored and shown by name now, as in descriptions (Phase 5 C3). Nobody is notified and nobody starts watching until Phase 13, which reads the stored mentions and comment authors.** | Same split as Phase 5. Building notices now would build Phase 13 early. |
| C2 | 9.5 lists an original estimate, time spent and time remaining. Phase 8's `estimate` is points or hours, per project. In an hours project it already is the original estimate; in a points project there is no time estimate at all. | **Hours projects: the original estimate *is* `estimate`, shown as "Original estimate" in the time tracking panel, with no second field (Phase 8 C1). Points projects: a separate "Original estimate" in time, `work_items.original_estimate_minutes`, shown only there. When a project's unit changes, the other value is kept but hidden, and returns if the unit changes back, as hidden custom field values do (7.5).** | Keeps Phase 8's promise of no duplicate in hours projects, while a points project still gets all of 9.5. Nothing is converted, as Phase 8 D15 says. |
| C3 | ADMIN-001 lists comments as a review trigger. An organization admin signed in as a user (through a reset link) can read, write, edit and delete that user's comments, react as them and log work as them, on restricted items too. | **Keep ADMIN-001, with its scope extended to comments, reactions and work logs, and no new controls.** | Nothing new is reachable: comments and work logs follow item access exactly, and the existing controls (audit, notice to the user, sessions ended) still apply. |
| C4 | `CLAUDE.md` and `README.md` 7.2 say work logs are append-only, but people mistype hours, and 9.5 says nothing about fixing them. | **A work log is never changed or removed. The person who logged it, or a project admin, *corrects* it: a new row that cancels the original (linked to it) and may give the right amount, date and note. Totals count both. The activity shows the original as corrected, with who and when. A correction by someone else is audited.** | Keeps the rule and still lets people fix mistakes, with the record of what was first logged. |

## Decisions for the owner

### Comments

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Content? | **Rich text schema version 2, parsed on the server like a description, with the same editor and toolbar. At most 64 KB per comment (descriptions allow 256 KB). Images are attachments of the item, uploaded and checked as in Phase 11 D17; an image from another item is copied if the person can view it, and otherwise left out with a message.** | 9.1 says "rich editor"; Phase 11 C1. One schema, one parser, one renderer. 64 KB is far more than a comment needs and bounds the activity's size. |
| D2 | Replies? | **One level: a reply belongs to a top-level comment. Replying to a reply adds to the same thread, with the person replied to mentioned at the start of the box, which they can remove.** | Threads stay readable on a narrow screen and in screen readers; deeper nesting adds little on an item. |
| D3 | Who may do what? | **Read comments and reactions: view the item. Add and reply: `items.comment`. Edit: the author, while holding `items.comment`. Delete: the author while holding `items.comment`, or anyone with `project.administer`. React: `items.comment`. Images in a comment also need `items.attach`; without it the editor offers no image button.** | 9.1, 9.2, 12.2. Viewers can be given "comment" (Phase 4 D18), so a Viewer may be able to comment and react but not edit the item. |
| D4 | Editing (9.2)? | **Edited in place with Save and Cancel. The comment shows "Edited" with the time on hover. Earlier text isn't kept. Each comment has a `version`; a save over someone else's newer save (an admin can't edit, so only the author's other tab) is refused with the current text (2.9).** | 9.2 asks for a mark, not versions. Not keeping old text means deleted or corrected words are really gone. |
| D5 | Deleting (9.2)? | **After confirmation. The text is cleared and the row kept, so replies stay in place under "This comment was deleted". A deleted comment with no replies left disappears from the list. Deletion by someone other than the author is audited as `comments.deleted-by-admin` (item, comment and author IDs; never the text). Reactions on a deleted comment are removed. Images it showed stay on the item as attachments.** | 9.2. Clearing the text removes what was said. Attachments are the item's (Phase 11), and removing them stays a separate, warned step. |
| D6 | Mentions? | **Mention picker in the comment editor: anyone with `items.comment` can search, by name, active people who can view this item (for a restricted item, only those it lets in), at least 2 characters, 10 results, name only. A mention of someone who can't view the item (pasted, or who lost access later) still shows their name to readers who can view it; Phase 13 sends notices only to people who can view the item.** | 9.1 and C1. Offering only people who can see the item avoids pointing at a restricted item they can't open. Phase 5 D7's picker needs `items.edit`, which a commenting Viewer may lack. |
| D7 | Reactions (9.1)? | **Ported from the Knowledge Hub: on comments, any emoji from `emojibase-data`'s list, six common ones offered first and the rest found by name. Each person adds each emoji once per comment; at most 20 different emoji per comment. Each reaction shows its count, and the names on hover and to screen readers. Not in history, audit or activity, and nobody is told.** | 9.1. Proven code and an MIT data package; the limit keeps a comment's row of reactions short. |
| D8 | Order and length? | **Threads newest first by default, with an "Oldest first" choice kept per person in the browser. Replies always oldest first under their thread. 20 threads at a time with "Show more". Limits: 2,000 comments per item and 500 replies per thread, deleted ones counted.** | Newest first suits busy items. Limits bound reads and the matrix's worst case; the same numbers as the Knowledge Hub. |
| D9 | Double submits? | **Adding a comment or reply takes an idempotency key from the form, as item create does (`README.md` 7.5).** | A retried request after a dropped connection must not post twice. |

### Activity

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D10 | The activity (9.4)? | **The "History" section becomes "Activity", with tabs: All, Comments, History and Work log. Comments is the default. The All tab merges comment threads, history changes and work logs by time, newest first, 50 entries at a time with "Show more". The choice of tab is kept per person in the browser.** | 9.4. Comments are what people read most; history and work logs one click away. |
| D11 | History in the activity? | **Shown as now, through the existing history read, grouped by change. New history fields: `time-remaining` and `original-estimate` (C2). Comments, reactions and work logs write no history rows; they are their own records, shown in their tabs.** | 9.3 is about item fields. Putting comments into history would copy their text into an append-only table, so a deleted comment's words could never be removed. |
| D12 | The item's `updated` time and version? | **Adding, editing and deleting a comment and logging or correcting work set the item's `updated_at`. Only changes to the item's own fields (remaining time, original estimate) raise its `version`. Reactions change neither.** | "Recently updated" (4.5) should notice new comments and work. The version guards field edits, which comments don't touch. |

### Time tracking

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | How time is written? | **Durations typed as hours and minutes: `3h`, `45m`, `1h 30m` or `1.5h`, shown as `1h 30m`. Stored as whole minutes. No days or weeks.** | A "day" means different hours to different teams; hours and minutes don't. |
| D14 | Work logs (9.5)? | **`item_work_logs`: item, person, the day the work was done (a date without time, not after today in the person's time zone, from 2000 on), minutes (1 minute to 999 hours), a note (plain text, one or more lines, up to 1,000 characters, optional), when it was logged. Needs `items.log-work`. Append-only by trigger and runtime grants, as history. Takes an idempotency key.** | 9.5 and `README.md` 7.2. A note is plain text: it is a record, not a document. |
| D15 | Corrections (C4)? | **"Correct" on a log opens it filled in; saving appends a row that cancels the original (`corrects_log_id`) and, unless the person chooses "Remove this entry", a new log with the new values. Allowed for its logger while holding `items.log-work`, or anyone with `project.administer`. A log can be corrected once; its replacement can be corrected again. A correction by someone other than the logger is audited as `time-tracking.log-corrected-by-admin` (IDs only).** | C4. One link per log keeps totals and the display simple. |
| D16 | Time spent? | **The sum of the item's work logs, cancelled ones excluded, computed when read. Not stored on the item.** | Always right, and an item has few logs. Reports (Phase 16) can sum the same table. |
| D17 | Time remaining? | **`work_items.remaining_minutes`, empty until someone sets it. While empty, it reads as the original estimate minus time spent, never below zero. Logging work offers "Reduce remaining by the time logged" (default), "Set remaining to" and "Leave remaining". Remaining can also be edited in the time tracking panel by anyone with `items.log-work`. Every change to it writes a `time-remaining` history row. A correction doesn't change remaining unless the person asks.** | 9.5. The same three choices people expect from time tracking tools, and remaining always shows something useful. |
| D18 | Original estimate? | **Hours project: the existing estimate field (C2), edited with `items.edit` as today. Points project: "Original estimate" in the time tracking panel, a duration from D13, edited with `items.edit`, kept in history as `original-estimate`. Also on the create form in points projects.** | C2. The estimate is a field of the item, so it follows `items.edit` like the others. |
| D19 | Showing it? | **A "Time tracking" block in the details panel: a bar of spent against remaining, with original estimate, spent and remaining in words beside it ("6h logged, 2h remaining, 8h estimated"), and "Log work". Logged more than estimated shows the overrun in words and with the warning token. Not on board cards or backlog rows in v1.** | 9.5 where people already look. The text carries the meaning; colour only repeats it. |

### Live updates, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D20 | Live updates? | **Comment, reaction and work log changes send the item's `updated` event after commit, IDs only, rechecked per reader. An open comment box or log form keeps what is being typed when the activity refreshes.** | Same rules as every other item change. Losing a half-written comment to someone else's reaction would be worse than no live update. |
| D21 | Audit? | **New events: `comments.deleted-by-admin` (D5) and `time-tracking.log-corrected-by-admin` (D15), IDs only. Adding, editing and own deletion of comments, reactions and work logs aren't audited. Comment text, notes and emoji never reach audit, logs or the outbox.** | 9.2 and 16.3. Item activity is its own record; audit is for one person acting on another's words. |
| D22 | Migration? | **One generated migration: `item_comments`, `comment_reactions`, `item_work_logs`, `work_items.remaining_minutes` and `original_estimate_minutes`, and the two history fields. A custom migration (`drizzle-kit generate --custom`) adds the append-only trigger for `item_work_logs`; `APPEND_ONLY_FOR_RUNTIME` gains it. Tested over Phase 11 data.** | `CLAUDE.md`. Nothing to backfill. |
| D23 | New packages? | **`emojibase-data` 18.0.0 (MIT), the Knowledge Hub's version and today's latest. Licenses of the installed tree checked before the build.** | D7. Free and AGPL-3.0 compatible. |

## Adapted from the Knowledge Hub

| Knowledge Hub file | Here | Changes |
|---|---|---|
| `src/modules/comments/reactions.ts` | `src/modules/comments/reactions.ts` | Comments on items only, not pages; `items.comment` through `requireItemPermission`; live event after commit |
| The reactions row and emoji search in `src/components/page-comments.tsx`, `src/components/editor/emoji.ts` | `src/components/comments/reactions.tsx`, `src/components/editor/emoji.ts` | Rebuilt on Phase 3's shared components and tokens |
| `comments.deleted` clearing the body and keeping replies (its 6.5), its comment limits | `src/modules/comments/comments.ts` | Item comments with one level of replies, rich text version 2, admin deletion by permission |

**Left out:** inline comment threads and anchors, resolving threads, page reactions, its smaller comment schema, page-change notices and its comment listing (comments here are read with the item's access, not page access).

## Tables

| Table | Purpose |
|---|---|
| `item_comments` | Organization, project, item, thread (null for a top-level comment), author, body and schema (cleared when deleted), edited at, deleted at and by, version, created at |
| `comment_reactions` | Organization, comment, person, emoji, created at; unique per comment, person and emoji |
| `item_work_logs` | Organization, project, item, person, work date, minutes, note, the log it corrects (if any), created at. Append-only |

Also: `work_items.remaining_minutes` and `original_estimate_minutes` (both 0 to 999 hours, or empty), and `time-remaining` and `original-estimate` in the history field check.

## Rules

- A comment's, reaction's and work log's rights come only from its item, through `itemAccess` and `requireItemPermission`.
- A comment, reply, reaction or work log on a hidden item answers exactly as one on a missing item; so does a missing or deleted comment.
- Comment text and work log notes never reach audit, logs, the outbox or history.
- Work logs are never updated or deleted, by the app or the runtime role.
- Every change runs in one transaction with its live event; no network calls inside.

## In scope

1. Comments: add, reply, edit, delete, mentions and images (D1 to D6, D8, D9).
2. Reactions (D7).
3. The Activity section and its tabs (D10, D11).
4. Work logs, corrections, remaining time and the original estimate (D13 to D19).
5. Live updates, audit, `updated_at` and the migration (D12, D20 to D22).

## Out of scope

Notices for comments and mentions, and watching people who comment (Phase 13, C1); searching comment text (8.2, Phase 14); time in lists, filters and bulk edit (Phase 14); time and hours reports (Phase 16); work in "Your work" and profiles (Phase 17); moving, cloning and deleting items with their comments and logs (Phase 18; cloning never copies comments or work logs, 2.7); comments and work logs in CSV (Phase 19); comment visibility by role (9.6, Later); archived projects, which don't exist yet (the phase that adds archiving refuses these changes there, as for attachments).

## Tests

- **Unit:** durations (typed forms, limits, display); remaining time when empty, set, overrun and after a correction; the work date's range and time zone edge; correction rules; comment size limit and version 2 parsing for comments; who may edit, delete and correct; reply targets (one level); emoji accepted and refused; the reaction limit.
- **Integration:**
  - comments: add, reply (and reply to a reply), edit with the edited mark, conflicting edit, delete own (with and without replies), admin delete with audit and no text, the limits, idempotent add, images in comments (own, copied, left out, needing `items.attach`), mentions picker limited to people who can view the item;
  - reactions: add, repeat, remove, 20-emoji limit, unknown emoji refused, removed with their comment;
  - work logs: log, reduce, set and leave remaining, correction and removal by the logger and by an admin (audited), a second correction refused, totals, append-only refusal as the runtime role, idempotent log;
  - estimates: hours project uses `estimate` as the original; points project's own field with history; changing the unit hides and brings back the other value;
  - activity: tabs and the merged order, paging, history fields;
  - live hub: each change reaches only readers of the item, with IDs only, after commit;
  - upgrade over Phase 11 data: tables created, items and history unchanged, the new checks and trigger hold.
- **Permission matrix:** every new read (comments, reactions, work logs, activity, mention picker) and command (add, reply, edit, delete, react, log, correct, remaining, original estimate) for every existing actor, including a Viewer given "comment", with hidden and missing items and comments compared exactly, on the restricted item and its subtask.
- **No text where it mustn't be:** after the browser run, audit, outbox, jobs, history and logs hold no comment text or work log note.
- **Browser:** two browsers on one item: one comments and the other sees it live without losing a half-written reply; reply, edit and delete; a project admin deletes another's comment; a mention picked and shown by name; an image pasted into a comment; reactions added and removed; log work with each remaining choice, correct a log, and see the time tracking bar; the points project's original estimate; the activity tabs; a Viewer with only "comment" can comment but not log work; axe on the new parts in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 11 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No comment text, notes or secrets in audit, outbox, logs or the repository
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 12? |
|---|---|
| `next dev` timing near the 2-second live limit for field setup and saved images (Phases 10 and 11) | No; reported as runs come out |
| Archived projects should refuse attachment changes (Phase 11) | No; no archiving yet. The same applies to comments and work logs |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-12-Completion-Report.md`, with the same sections as before.
