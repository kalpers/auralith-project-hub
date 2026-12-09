# Phase 17 Completion Report

**Status: accepted by the owner on 2026-12-09 (`fe8f555`, CI passed).** The plan was approved as recommended on 2026-12-09 (C1 to C5, D1 to D24).

## Summary

Home now shows "Your work", and people have profiles with a title and a photo (area 15). Everything on them shows only what the reader can view.

- **Home (15.1, D1 to D8).** `/` shows the security notices first, then five lists:
  - **Assigned to me:** unresolved items, by priority then due date, 10 rows. It uses the same query as the dashboard gadget.
  - **Reported by me:** newest first, 10 rows, resolved ones included.
  - **Watched:** items the person watches (muted ones left out), most recently updated first.
  - **Recently viewed:** the latest 10 items opened.
  - **My projects:** up to 8 projects the person can browse, recently opened first, then by name, with Board and Backlog links where the template has them, and "All projects".
  - Each of the first three shows the viewable total and "Open in search". A line links to "My dashboards".
  - There is no live stream. Home shows "Updated" with a time, has a Refresh button, and refetches every 5 minutes while the tab is visible.
- **Recently viewed (C1, D5).**
  - A new private table `recent_views` holds a person, a kind (item or project), the target's ID and a time. One row per person and target, at most 50 per person, oldest removed.
  - A view is remembered after the page's own read, never inside it, and a failure never fails the page. A repeat view within a minute writes nothing.
  - Only what the person can view when they open it is remembered. A view of an item that is restricted later drops out of Home silently.
  - Item pages and every project page record views (projects through `getProject`).
- **Profiles (15.2, D9 to D12).** `/people/<userId>`, for any signed-in person in the organization:
  - Name, photo or initials, title, SBUs and "Recent work you can see" (up to 10 items assigned to or reported by the person, newest change first, from what the viewer can view).
  - Never an email address. A deactivated person shows a "Deactivated" badge. An anonymized person shows only the placeholder name. A missing, malformed or other-organization ID gives the same not found.
  - SBUs show only on the person's own profile or where the viewer may see the SBU's members (`sbu.view-members`).
- **Title and photo (D13, D14).**
  - Titles are plain text, up to 100 characters, cleaned (NFC, control characters to spaces, trimmed) in the module, not only in the form, and by a database check.
  - Photos are PNG, JPEG or WebP up to 2 MB, recognized by their bytes. SVG, other kinds, junk and oversize are refused, and the stored bytes are released again. They go through `stored_objects` (scan, release through the outbox). Replacing or removing a photo releases the old bytes.
  - People edit both on their account page ("Profile" section). An organization admin (`users.manage`) can remove another person's title or photo from their profile, audited. Anonymizing clears both and deletes the person's remembered views.
- **Where photos and links appear (D15).** The profile, account page, app bar (button and menu), item screen (assignee and reporter), and comments. Boards, lists and cards keep initials. The photo is drawn over the initials, so one that fails to load leaves the initials. Names on the item screen and in comments link to the profile, and the app-bar menu has "My profile".
- **The photo route (C4).** `/api/people/<id>/photo` answers any signed-in person. It is authorized on every request, has `nosniff`, a sandboxing CSP, `Cache-Control: private, no-cache` and an ETag, and answers a missing photo, an anonymized person and another organization's person the same way. The upload is `/api/account/photo`, which checks the origin first.

## Adapted from the Knowledge Hub

As the plan's "Port" table says. Copied and renamed: the title rules, the photo kinds and size limit, the photo route's headers, admin removal of a title or photo, clearing on anonymize, and the upload component. Changed: photo bytes use this product's `stored_objects` (with scan and release) instead of a bare key on `users`, recent work reads work items through `itemAccess`, and SBUs use `sbu.view-members`. Left out: rate limits (Phase 20), the Knowledge Hub's page-based recent work, spaces. Nothing is imported from the other repository.

## Environment

Windows 11, Node 26, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright. No new packages (D24).

## Policies

- **Visibility (README 6, C3).** Every Home list and every profile's recent work uses `itemAccess` with the reader's access at read time. Totals count only viewable items. Nothing mentions a hidden item. A hidden and a missing item are the same, and a view of either is not remembered.
- **Permissions (D17).** No new codes. Home and profiles need an active account. Title and photo edits are the person's own. Removal needs `users.manage`, which only organization admins hold.
- **No content leaves (D20).**
  - Four new audit events (`users.title-changed`, `users.photo-changed`, `users.title-removed`, `users.photo-removed`) name only who and whose, with empty details. Home loads, profile views and remembered views aren't audited.
  - Recent views hold only IDs and a time. Photos are released through the outbox by storage key only.
  - No live events were added (D21).
- **Accepted risks.** ADMIN-001's scope now names Home and the profile title and photo, and ITEMS-001 records the Phase 17 review. Both with no new controls, as approved (C2, C3). `docs/accepted-risks.md` is updated.
- **Transactions.** Setting a photo stores the bytes outside any transaction, then records the object, switches the photo, releases the old one and audits, all in one transaction with no network calls.

## Architectural decisions

- **`setMyTitle` cleans and checks the title itself.** The plan says validation is on the server. My first version relied on the form action to clean it. Now the module applies the same rules (and refuses an over-long one with `validation_failed`), whoever calls it.
- **A photo's stored object is held by its person.** `releaseObjects` and the hourly leftover cleanup both skip an object that `users.photo_object_id` points to. A foreign key also stops it being deleted under the person. This changes Phase 11's two functions slightly, and a test covers the cleanup.
- **The 50-view limit is shared by items and projects.** The plan says "at most 50 rows per person", so one cap covers both kinds.
- **`assignedToMe` is exported from `gadgets.ts`** so Home uses exactly the dashboard's query (D2). The permission matrix lists it as an internal helper.
- **Profile link targets are 32 px high** (`PersonLink` and the comment author). Axe flagged the first version at 20 px (WCAG 2.2 target size), and at 24 px the link was still partly covered by the open status menu in the look-and-feel test. 32 px is also a better touch target.
- **No new indexes (D19).** The measured times are far inside the limits (below), so none of the candidate indexes was added.

## Migrations

| Migration | Contents |
|---|---|
| `0027_profiles_home` | `users`: `title` (1 to 100 characters or null), `photo_object_id` (reference to `stored_objects`), `photo_kind` (PNG, JPEG or WebP only), `photo_changed_at`, with a check that the three photo columns are all set or all null. New table `recent_views` (organization, user, kind `item` or `project`, target ID, viewed at; unique per person, kind and target; index on person and time). Generated, no backfill. |

Reviewed and applied to the test database by the test runs. It was not applied to the development database when this report was first written, although the report said so: the owner's first sign-in failed with "Failed query" on `users` until `npm run db:migrate` was run. It has been applied since, and the columns and `recent_views` are there. After pulling this phase, run `npm run db:migrate`. `phase-17-upgrade.test.ts` applies it over Phase 16 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; `/people/[userId]` and `/api/people/[userId]/photo` are listed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Licenses | Unchanged: no packages added or updated (D24). The `package.json` change in the working tree is the owner's earlier demo-script lines, not this phase |
| `npm run test:unit` | **867 passed** (41 files) |
| `npm run test:integration` | **5,326 passed**, 1 skipped, in the full run. Two tests, one in the bulk edit file and one in the links file, timed out at 20 seconds under load; both files pass when rerun (38 passed with the seed test). Those two files and the seed test were run after the last edit to the seed test. Only class names in two components changed afterwards |
| `npm run test:e2e` with `CI=1` against the production build | Full suite on the final code: **117 passed, 1 failed**, 4 did not run after the failure. The failure was `work-items.spec.ts`'s 2-second live check "a conflicting edit to the same field" (Phase 5's known timing carry-over). It and the 4 specs after it, rerun alone on the same build, passed (11 passed). The two earlier full runs on near-final code did not show it |
| `npm run test:e2e` against `next dev` | The new spec (7), `accounts.spec.ts` and `look-and-feel.spec.ts`: **23 passed**, after clearing `.next/dev`. The full suite was not run on `next dev` |
| `db:generate` | No changes; the migration reviewed |
| Permission matrix | The item matrix covers every exported operation of the home and profile modules for all 15 kinds of actor: `getHome`, `getProfile`, `setMyTitle`, `setMyPhoto`, `removeMyPhoto`, `removeProfileItem` and `openPhoto`, plus missing-person cases. A "Phase 17 reads" check runs for each reader: a profile's recent work contains only items that reader can open, and the restricted items only appear for people in the restriction. Another check shows a remembered view disappears once its item is restricted and is not recorded for a hidden or missing item |
| Screens and access | Two new pages, both needing sign-in, added to `accounts.spec.ts`'s page list and `look-and-feel.spec.ts`'s screens and phone list. Home, the account page's profile section, the profile and the moderation section pass axe in light, dark and at 320 px |
| Text in audit, outbox, jobs and notifications | After the dev browser run: 50 audit rows, 4 outbox rows, 1 job and 1 notification. None held the title "Net mender" or the file name "me.png" (0 in each). 4 audit rows were the profile events, so the events were written. The title itself was removed in that run, so it has no row of its own to count as a control. The integration test also checks audit and outbox for the titles it used |
| Performance (D22) | 12 projects, 5,004 items, one in a hundred restricted. Home **114 ms**, a profile's recent work **37 ms** (limits 1.5 s and 1 s) |
| Atlassian names, icons, colors or copy | None. Icons are Lucide's, colors are the existing theme tokens, wording is this product's own |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, no Drizzle in components, no raw colors (`raw-colors.test.ts` passes). Route handlers only call modules |
| Secrets | None in the changed and new files |
| CI | **Passed**, as reported by the owner on 2026-12-09 |

### Browser runs

- **First runs of the new spec** needed test fixes only: a cold `next dev` compiling Home and the item page took longer than the default waits, an expected count of two avatar images in the top bar (the button and its menu), the viewer's own email in the menu, my own wrong expectation about which items Cara may see on Ada's profile, and the default not-found wording. The app was right each time.
- **Target size.** Axe found the new reporter link too small on the item screen (fixed, see Architectural decisions).
- **Transition colors.** One 320 px run read a button mid-fade. The spec now waits 500 ms before each axe run so colors are final.
- **`next dev` sign-in loop** came back again and cleared after deleting `.next/dev`, as in Phases 14 to 16.
- **Port 3200.** A dev server from 2026-12-07 (PID 21556) held it. I stopped it with the owner's approval and did not restart it. Run `npm run dev` to bring it back.

## Tests executed

- **Unit, `home-rules.test.ts` (new):** title cleaning (trimming, control characters, 100 characters counted as characters, NFC), photo kinds (never SVG or GIF), the photo address, which SBUs a viewer sees, and the order and limit of "My projects".
- **Integration, `tests/integration/home/home-profiles.test.ts` (new, 23 tests):**
  - Home's lists and totals, muted watches, restricted items and their subtasks hidden from people not let in, and a remembered view dropping out after a restriction.
  - Views of hidden or missing targets not remembered, a repeat view changing nothing, the 50-view cap, a failure never raising, and project views feeding "My projects".
  - Profiles: no email, recent work per viewer, SBU visibility, the ten-item limit, and the same not found for a missing person.
  - Title: set, clear, clean, limit, audit without text. Photo: PNG and JPEG, replacing releases the old bytes, SVG, text, oversize and scanner refusals leave nothing behind, own removal, admin removal (and nobody else), anonymizing clears title, photo and views, and the leftover cleanup keeps a photo's object.
  - No title text, file names or photo bytes in audit or the outbox.
- **Integration, `home-performance.test.ts` (new):** D22's measurements above, in a database of its own.
- **Upgrade, `phase-17-upgrade.test.ts` (new):** Phase 16 migrations and data, then Phase 17. People, items and dashboards are unchanged, nobody has a title or photo, and `recent_views` starts empty. The title, photo, foreign key and recent-view rules all refuse what they should.
- **Permission matrix and seed test:** see Validation results. The seed test lists `recent_views`.
- **Browser, `home-profiles.spec.ts` (new, 7 tests):**
  - Home lists what is assigned, fills Recently viewed as an item opens, and shows the project with Board and Backlog.
  - Home leaves out the restricted bug for readers and shows it to the person let in.
  - A person sets a title and photo, and they show on the profile, in the top bar and on an item. The photo route answers with the right headers, and the profile shows no email.
  - A non-image "photo" is refused.
  - Another person sees only the work they can view on two profiles, and a missing or malformed address is not found.
  - An organization admin removes a photo and a title, and a member has no such button.
  - axe on Home, the account section, the profile and the moderation section, in light and dark and at 320 px.
- **Older browser specs updated:** `accounts` lists `/people/[userId]`. `look-and-feel` checks it in both modes and at 320 px.

## Not tested

- **The 5-minute Home refetch and its visibility check.** The browser test uses Refresh. The refetch is the existing `AutoRefresh` component, as for dashboards.
- **A real ClamAV scan of a photo.** The tests use a stand-in scanner that refuses or fails. The real scanner is covered by Phase 11.
- **Photos in S3.** Photos use the same storage service as attachments, and the matrix and integration tests use the disk adapter. The S3 adapter's tests are Phase 11's.
- **A recent view opened from the search side panel.** Only the item screen and project pages record views. The side panel only links to the item screen.
- **WebP photos.** Accepted by the same byte check as PNG and JPEG, but the tests use PNG and JPEG samples.

## Remaining issues

- **`next dev` sign-in loop** needs `.next/dev` deleted. Still open from earlier phases.
- **The 2-second live checks** can miss on a loaded machine (one did in the third full production run). Carried over from Phases 5, 10 and 11.
- **Two integration timeouts under a full parallel run** (bulk edit and links, 20 seconds). They pass alone. Worth a look in Phase 21's load work.
- Carried over: the backlog's "Open the full form" not carrying the sprint, "count everything" at 550 ms, the release success message, archived projects (Phase 18), and the owner role being a PostgreSQL superuser (Phase 22).
- **The demo-data tooling** in the working tree (`src/cli/demo-data/`, `dev-network.ts`, `seed-demo-data.ts`, and changes to `.env.example`, `next.config.ts`, `package.json` and `tooling-env.ts`) is not part of this phase and is not committed or touched (C5).

## Files

**New:**
- **Schema and migration:** `src/db/schema/recent-views.ts`, `drizzle/migrations/0027_profiles_home.sql` and its snapshot.
- **Modules:** `src/modules/home/` (`home-rules.ts`, `home.ts`, `recent-views.ts`), `src/modules/organization/profiles.ts`.
- **Pages, routes and components:** `src/app/people/[userId]/page.tsx`, `src/app/api/people/[userId]/photo/route.ts`, `src/app/api/account/photo/route.ts`, `src/components/home-item-list.tsx`, `src/components/photo-upload.tsx`.
- **Tests:** `home-rules.test.ts`, `tests/integration/home/` (`home-profiles.test.ts`, `home-performance.test.ts`), `tests/integration/database/phase-17-upgrade.test.ts`, `tests/e2e/home-profiles.spec.ts`, `tests/helpers/home-fixtures.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Schema:** `users.ts`, the schema index, the migration journal.
- **Modules:** audit event definitions, account (title and photo for the account page), user anonymizing, project reading (`getProject` records views), stored objects and attachments cleanup (a photo's object is kept), work items (photos for the people on an item), comments (photos for authors), the dashboard gadgets (`assignedToMe` exported).
- **Pages and components:** `src/app/page.tsx` (Home), the account page and actions, admin actions (profile removal), the item page, `item-fields.tsx`, `item-comments.tsx`, `avatar.tsx`, `app-bar.tsx`, `page-data.ts`.
- **Tests:** the item matrix, the seed test, `accounts.spec.ts`, `look-and-feel.spec.ts`.
- **Docs:** `accepted-risks.md` (ADMIN-001 scope for C2, ITEMS-001 review for C3), the plan's status.

`git status` lists them all.
