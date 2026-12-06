# Phase 12 Completion Report

**Status: built and validated; awaiting owner review.**

## Summary

Items now have comments, an activity view and time tracking (area 9).

- **Comments (9.1, 9.2, D1 to D9).**
  - Comments and replies use the rich editor and rich text schema version 2, parsed and checked on the server. A comment holds at most 64 KB.
  - A reply belongs to a top-level comment. Replying to a reply adds to the same thread and starts with a mention of the person replied to.
  - Mentions are picked from active people who can view the item, at least 2 characters and 10 results. They are stored by ID and shown by current name. Nobody is notified yet (C1, Phase 13).
  - Images in a comment are attachments of the item, as in descriptions. Adding one needs "attach files".
  - The author edits their own comment while they may comment. The comment then shows "Edited", with the time on hover. A save over the author's newer save from another tab is refused, and the editor keeps the text.
  - The author, or a project admin, deletes a comment after confirming. The text is cleared and its reactions removed. Replies stay under "This comment was deleted"; a deleted comment with no replies disappears. A delete by someone other than the author is audited as `comments.deleted-by-admin`, with IDs only.
  - Threads are shown newest first, with an "Oldest first" choice. The page shows 20 threads at a time, with Show more. Limits: 2,000 comments per item and 500 replies per thread.
  - Adding a comment takes an idempotency key, so a retried request doesn't post twice.
- **Reactions (D7).** Any emoji from `emojibase-data`, six offered first, the rest found by name. Each person adds each emoji once per comment, and a comment has at most 20 different emoji. Counts show, with the names on hover and to screen readers. Reactions write no history or audit, and don't move the item's updated time.
- **Activity (9.3, 9.4, D10 to D12).**
  - The item's "History" section is now "Activity", with the tabs All, Comments (the default), History and Work log. Arrow keys, Home and End move between tabs.
  - The browser remembers the chosen tab. All merges threads, history changes and work logs by time, newest first, 50 at a time.
  - Comments and work logs set the item's `updated_at`. Only the remaining time and the original estimate raise its version.
- **Time tracking (9.5, C2, C4, D13 to D19).**
  - Durations are typed as `3h`, `45m`, `1h 30m` or `1.5h`, and shown as `1h 30m`. They are stored as whole minutes, up to 999 hours.
  - Anyone with "log work" logs time, with a day, an optional plain-text note of up to 1,000 characters, and one of three choices for the remaining time: reduce it, set it, or leave it.
  - Work logs are append-only. Their logger, or a project admin, corrects or removes one by appending a new row, and the original stays in the list, struck through and marked with who and when. A correction by someone else is audited as `time-tracking.log-corrected-by-admin`, with IDs only.
  - Time spent is the sum of the current logs. Remaining time is stored when someone sets it. Until then it reads as the original estimate less time spent, never below zero.
  - In an hours project the original estimate is the item's estimate. A points project has its own original estimate, edited in the time tracking block or set on the create form.
  - A "Time tracking" block in the details panel shows a bar of time spent and the same in words, for example "6h logged, 2h remaining, 8h estimated". It states any overrun in words.
- **Live updates (D20).** Every comment, reaction and work log change sends the item's `updated` event after commit, with IDs only, checked per reader. A half-written comment, reply or log form keeps its text when the screen refreshes.

C1 to C4 and D1 to D23 were built as approved on 2026-12-05. ADMIN-001 now covers comments, reactions and work logs (C3). Details decided while building are listed under Architectural decisions.

## Adapted from the Knowledge Hub

| Knowledge Hub | Here | Changes |
|---|---|---|
| `src/modules/comments/reactions.ts` | `setReaction` in `src/modules/comments/comments.ts`, `isKnownEmoji` in `src/modules/comments/emoji.ts` | Item comments only; `items.comment` through `requireItemPermission`; the item's live event after commit |
| `src/components/editor/emoji.ts` | Same path | Comments only |
| The reactions row in `src/components/page-comments.tsx` | `Reactions` in `src/components/comments/item-comments.tsx` | Rebuilt on Phase 3's shared components and tokens |
| Clearing a deleted comment's body and keeping its replies; its comment limits | `src/modules/comments/comments.ts`, `comment-rules.ts` | One level of replies, rich text version 2, deletion by `project.administer` |

Left out, as planned: inline comment threads and anchors, resolving threads, page reactions, the Knowledge Hub's comment schema, page-change notices and its comment listing.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1, Versity S3 Gateway v1.11.0. New package: `emojibase-data` 18.0.0 (MIT, D23).

## Policies

- **Visibility (README 6).**
  - A comment's, reaction's and work log's rights come only from its item, through `requireItemPermission` and `holdsOnItem`.
  - The item screen reads comments and work logs only after the item is checked.
  - A comment, reply, reaction or work log on a hidden item gets the same answer as one on a missing item. So does a missing, deleted or already-replaced comment or log. The matrix compares them exactly.
  - The mention picker offers only active people who can view the item.
- **Permissions.**
  - Reading needs only access to the item.
  - Commenting, replying and reacting need `items.comment`. Editing needs `items.comment` and being the author. Deleting needs that, or `project.administer`.
  - Logging work and setting the remaining time need `items.log-work`. Correcting a log needs `items.log-work` and being its person, or `project.administer`.
  - A points project's original estimate needs `items.edit`.
  - A Viewer given "comment" can comment and react but not log work. The matrix covers this case.
  - Organization admins get no access to comments or work logs.
- **Content.** Comment bodies are rich text schema version 2, parsed on the server, with no HTML. Work log notes are plain text without control characters, shown as text. Emoji must be on `emojibase-data`'s list, without flag parts.
- **Append-only.**
  - `item_work_logs` refuses updates, deletes and truncation by trigger (migration 0020), even for the owner role. `APPEND_ONLY_FOR_RUNTIME` includes it, so the runtime role has no update or delete grant.
  - Comments aren't history. They are edited and deleted in place, as D4 and D11 decided, so a deleted comment's words are really gone.
- **Transactions.** Each change runs in one transaction with its live event and history, with no network calls inside. Images in a comment are settled inside it, as in descriptions.
- **Audit (D21).** `comments.deleted-by-admin` (target: the comment; details: item and author IDs) and `time-tracking.log-corrected-by-admin` (target: the work log; details: item ID, the logger's ID, and whether it was removed). Comment text, notes and emoji never reach audit, logs, the outbox or history.
- **Live updates.** Every change sends the item's `updated` event, with IDs only, after commit, checked per reader.

## Architectural decisions

As approved in `docs/Phase-12-Comments-Activity-Time-Implementation-Plan.md`. Details decided while building:

- **Two migrations, not one (D22).** `0019` is generated. `0020` is custom (`drizzle-kit generate --custom`) and holds only the append-only trigger. The plan called both a single migration with a custom part. Drizzle generates them as two files.
- **The work log model (C4, D15).**
  - Each row has a `kind`: `log`, `correction` or `removal`. A correction or removal names the row it replaces in `replaces_log_id`, which is unique, so a log is replaced at most once. The plan called this column `corrects_log_id`.
  - A removal row holds no minutes, day or note.
  - Each row keeps `user_id` (whose time it is) and `created_by_user_id` (who wrote the row). When an admin corrects someone's log, the time stays that person's, and the list says who corrected it.
  - Two people replacing the same log at once: the unique index refuses the second as a conflict.
  - A correction can itself be corrected, and that new row replaces it.
- **A correction doesn't change the remaining time (D17).** The correct form says so. Someone who wants a different remaining time changes it in the time tracking block, which writes history. The form has no remaining-time choice of its own.
- **A reply's target is checked before its text.** Otherwise a reply to a hidden comment with bad text would answer "invalid" while one to a missing comment answers "not found". The matrix found this.
- **The comment order is kept in a cookie, not local storage (D8).** It is still kept per browser, and the server renders the chosen order the first time, with no reordering after load. The activity tab is kept in local storage (D10).
- **Reactions don't move `updated_at` (D12)** but do send the live event, so other open screens show them.
- **Images in comments count as used in the item's text.** Removing an attachment that a comment shows now warns first, as it does for the description (Phase 11).
- **Reactions live in the comments module** (`comments.ts`, `item-comments.tsx`), not in separate `reactions` files as the plan's table said. They share its lookups and locks.
- **The browser spec adds a Viewer through `tests/helpers/comment-viewer.ts`,** which grants the role to one person and lets Viewers comment.

## Migrations

| Migration | Contents |
|---|---|
| `0019_comments_activity_time` | `item_comments`: organization, project, item, thread (null for a top-level comment, never itself), author, body and schema (both set, or both cleared once deleted), edited at, deleted at and by (set together), version, created at; indexes on item, thread and author. `comment_reactions`: organization, comment, person, emoji (1 to 32 characters), created at; unique per comment, person and emoji. `item_work_logs`: organization, project, item, kind, the log it replaces (unique), whose time, who wrote it, day, minutes (1 to 59,940), note (up to 1,000), created at; a check on each kind's shape; indexes on item and person. `work_items.remaining_minutes` and `original_estimate_minutes`, each 0 to 59,940 or empty. `time-remaining` and `original-estimate` in the history field check. Generated. |
| `0020_work_logs_append_only` | The `refuse_work_log_change` trigger function, on row update and delete and on truncate. Custom SQL. |

Reviewed and applied to the development database with `npm run db:migrate`. `phase-12-upgrade.test.ts` applies them over Phase 11 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed (532 packages). It reports 4 moderate findings in the `esbuild` chain of development tools, which DEV-001 already covers. Unit tests pass again on the fresh install |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Licenses of everything installed for production | MIT (110 packages, including `emojibase-data`), Apache-2.0, ISC, BSD-3-Clause, 0BSD, MIT-0, Unlicense, and CC-BY-4.0 for `caniuse-lite`'s data. `sharp`'s Windows binary is Apache-2.0 and LGPL-3.0, and comes with Next.js as before. All compatible with AGPL-3.0 |
| `npm run test:unit` | 630 passed (30 files) |
| `npm run test:integration` | 3,096 passed and 1 skipped (33 files), as the runtime role. The skipped test is the real-ClamAV check, which runs only with `CLAMAV_HOST` (Phase 11) |
| `npm run test:e2e` with `CI=1` against the production build | **88 passed**, none flaky, after the last source change. The run before it, on the build before the create form's original estimate, also passed (87 of 87) |
| `npm run test:e2e` against `next dev` | **Not clean.** Last full run, after deleting `.next/dev`: 78 passed, 2 failed, 8 not run (later tests in the same serial specs). The 2 failures are the known ones: Phase 10's field-removal check and Phase 11's saved-image check, both 2-second live checks. `comments-time.spec.ts` passed in full. An earlier full run also failed `work-items.spec.ts`'s priority check and `attachments.spec.ts`'s attachment-list check against the 2-second limit (see Remaining issues). Single-spec runs on a cold `next dev` failed in `beforeAll` and hit the stale sign-in loop, as before |
| `db:generate` | No changes; both migrations reviewed |
| Permission matrix | `item-matrix.test.ts` has 2,039 tests, up from 1,634. Every new command and read is checked for every kind of actor, on the open item and the restricted one: add, reply, edit, delete, react, find people to mention, log work, correct, set remaining time, set the original estimate, and list comments and work logs. The Viewer role is given "comment" for this file, so a commenting Viewer is covered. The hidden-versus-missing comparison covers every command and read, including replies to and reactions on a hidden item's comment and corrections of a hidden item's log. The coverage test lists the five helpers without their own check (`readComments`, `commentImageBodies`, `timeSpent`, `itemTime`, `readWorkLogs`), which run inside reads that have already checked the item |
| Screens and access | No new pages. The item screen and create form gained sections inside their existing access. `accounts.spec.ts`'s page list passes unchanged |
| Comment text and notes in audit, outbox, jobs, notices, history and logs | After the production-build browser run: 112 audit rows, 3 outbox rows (all `files.object-released`), 1 job row, and history rows including 2 `original-estimate` and 2 `time-remaining`. No row held any of the run's comment or note words, which were present in 4 comment and 3 work log rows as a control. The one `comments.deleted-by-admin` row holds only the item and author IDs. The web server's output from the run holds none of them either. The new code writes no logs |
| Theme tokens | No new tokens or raw colors; the raw-color unit test passes. The overrun uses the existing warning token |
| Atlassian names, icons, colors or copy | None in `src/`. Icons are Lucide's `MessageSquareReply`, `Pencil`, `Trash2`, `SmilePlus` and `Clock` |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, and no Drizzle or `@/db` imports in `src/components`. Server actions only call modules |
| Secrets | None in the changed and new files |
| CI | Not run: the owner pushes |

## Tests executed

- **Unit:**
  - `time-rules.test.ts` (new): durations read and refused, including limits and zero only for the remaining time; display; stored minutes; work days from 2000 to today with a day's slack for time zones; notes; the original estimate per unit; remaining time when empty, set, reduced and over; the summary in words; who may correct.
  - `comment-rules.test.ts` (new): version 2 bodies with mentions and images; empty, unknown and oversized bodies refused; threads; paging; order; who may edit and delete; emoji known and refused.
- **Integration, `comments-and-time.test.ts` (new, 25 tests):**
  - **Comments:** add, reply and reply to a reply; order and paging; a retried add; empty and oversized text; a Viewer without "comment"; edit with the mark and a stale edit; own delete with and without replies; an admin's delete, audited with IDs only; the limits per item and per thread; `updated_at` without a version change.
  - **Images and mentions:** the item's own image kept, a visible item's copied, a hidden one's left out; "attach files" needed; the mention picker limited to people who can view the item; mentions shown by name.
  - **Reactions:** add, repeat, remove, names; the 20-emoji limit.
  - **Work logs:** each remaining-time choice with history; bad days, notes and durations; "log work" needed; a retried log; corrections and removals by the logger and an admin, audited; a second replacement refused; the runtime role unable to change or remove rows; setting and emptying the remaining time, with a stale value refused.
  - **Original estimate:** the estimate in an hours project and the item's own field in a points project, both kept across a unit change; set on create in a points project and refused in an hours project.
  - **Access and live:** a restricted item's comments and logs hidden exactly as a missing item's; every change reaching only readers of the item, with the ID only.
  - **Stored text:** no comment text or note in audit rows.
- **Upgrade (`phase-12-upgrade.test.ts`, new):** Phase 11 migrations and data, then Phase 12. Items, history and attachments are unchanged. No item has a remaining time or its own original estimate, and the new tables are empty. Every new check refuses what it should. Work logs refuse update and delete for the owner. History accepts the two new fields.
- **Permission matrix:** see Validation results. The seed test's table list includes the three new tables.
- **Browser (`comments-time.spec.ts`, new, 14 tests):**
  - **Live:** two browsers on one item. A comment with a mention picked from the list reaches the other browser within 2 seconds, while that browser's half-written comment keeps its text.
  - **Threads:** a reply, and a reply to a reply that starts with the mention; an edit marked "Edited", which another member can't do.
  - **Reactions:** added, seen live, removed.
  - **Images:** an image pasted into a comment shows in both browsers.
  - **Deleting:** the author deletes a comment without replies (it goes) and one with replies (the marker stays). A member can't delete another's comment, but the project admin can.
  - **Order:** the order choice is kept after a reload.
  - **Time:** the original estimate set in a points project; work logged with each remaining-time choice and an overrun; the original estimate on the create form; a log corrected and another removed, marked, with the totals updated; another member can't correct them.
  - **Activity:** the tabs, including the merged list, keyboard movement and the choice kept after a reload.
  - **Viewer:** a Viewer given "comment" comments but has no Log work or time edits.
  - **Accessibility:** axe on the comments, the log form, the work log and the merged list, in light and dark mode, and at 320 px without sideways scrolling.
- **Older browser specs updated:** `boards`, `workflows`, `backlog` and `work-items` now open the History tab before reading history. `timeline` and `look-and-feel` look for the links form's "Link" button and the description's toolbar inside their own sections, because the comment editor has a toolbar and a "Link" button too.

## Not tested

- An organization admin, or someone who lost access, sending comment or log requests from a browser. The matrix covers every operation for these actors.
- The comment limits and the 20-emoji limit in a browser. Integration covers them.
- The emoji search's results beyond the quick six in a browser. The server's list check is tested in unit tests.
- An admin's correction of someone else's work log in a browser. Integration covers it, with the audit row.

## Remaining issues

- **`next dev` timing on the item screen.** The item screen now also renders comments, work logs and time tracking, and on `next dev` some live checks sit at the edge of 2 seconds. Measured once with a longer limit (then restored byte for byte): another browser saw a priority change after 1,968 ms. One full `next dev` run failed that check and the Phase 11 attachment-list check; the last full run passed both. Against the production build every live check passed in both runs. As in Phases 10 and 11, I kept the 2-second rule rather than loosen it for dev.
- **A person's own page after a save on `next dev`.** A save refreshes the item screen twice (the form's refresh and the live event), while the other browser refreshes too. On `next dev` the saver's own page twice took more than 5 seconds to show their comment. The new spec gives the saver's own page 10 seconds (`SAVED`); the other browser keeps the 2-second limit. Against the production build both pass at once. A later change could skip the form's refresh while the live connection is open.
- **Archived projects.** There is no archiving yet. The phase that adds it should refuse comment, reaction and work log changes in an archived project, as for attachments.
- **Names in the plan.** The work log's link column is `replaces_log_id` with a `kind`, not `corrects_log_id`. The migration is two files, and reactions live in the comments module (see Architectural decisions).
- **Notices for mentions and comments** are Phase 13 (C1), which reads the stored mentions and comment authors.
- Carried over: the stale `.next/dev` sign-in loop (it appeared three times this phase, each cleared by deleting `.next/dev`), single specs on a cold `next dev` failing in `beforeAll`, Phase 10's field-removal check and Phase 11's saved-image check on `next dev`, and the backlog's "Open the full form" not carrying the sprint.

## Files

**New:**
- **Schema and migrations:** `src/db/schema/comments.ts`, `time-tracking.ts`; `0019_comments_activity_time.sql`, `0020_work_logs_append_only.sql` and their snapshots.
- **Modules:** `src/modules/comments/` (`comment-rules.ts`, `comments.ts`, `emoji.ts`), `src/modules/time-tracking/` (`time-rules.ts`, `work-logs.ts`), `src/modules/work-items/touch-item.ts`.
- **Actions:** `src/app/items/comment-actions.ts`, `time-actions.ts`.
- **Components:** `src/components/comments/item-comments.tsx`, `item-activity.tsx`, `time-tracking.tsx`, `src/components/editor/emoji.ts`.
- **Tests:** `time-rules.test.ts`, `comment-rules.test.ts`, `tests/integration/comments/comments-and-time.test.ts`, `phase-12-upgrade.test.ts`, `tests/e2e/comments-time.spec.ts`, `tests/helpers/comment-viewer.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Tooling:** `package.json` and the lock file (`emojibase-data`).
- **Schema and rules:** work items (remaining time, own original estimate), the schema index, item rules (history fields), audit event definitions, `roles.ts` (append-only tables), the migration journal.
- **Modules and pages:** work items (item read with time and comment images, create with the original estimate, history display), `page-data.ts`, the item screen, item actions, the create form, item history, the editor (people search for mentions).
- **Tests:** the matrix, the seed test, and the browser specs listed under Tests executed.
- **Docs:** `accepted-risks.md` (ADMIN-001, C3).

`git status` lists them all.
