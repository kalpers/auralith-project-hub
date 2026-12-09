# Phase 17: Home and Profiles Implementation Plan

**Status: approved by the owner as recommended, 2026-12-09 (C1 to C5 and D1 to D24).**

## Purpose

Add area 15:

- Home, "Your work": items assigned to me, reported by me, watched, recently viewed, and my boards and projects (15.1);
- profiles: name, initials, photo, title, SBUs and recent work the viewer can see (15.2).

Personal analytics are Later (15.3). The Roadmap doesn't mark this phase "port", but profiles, titles and photos were left out of Phase 2 and Phase 11 on purpose, and the Knowledge Hub has them. Profile code is adapted (see "Port").

## Starting state, checked 2026-12-09

- `main` at `7fff6b3`. Phase 16 accepted. Migrations `0000` to `0026`.
- The working tree holds uncommitted changes that are not part of this phase: `.env.example`, `next.config.ts`, `package.json`, `src/config/tooling-env.ts`, `src/cli/demo-data/`, `src/cli/dev-network.ts` and `src/cli/seed-demo-data.ts` (demo data tooling). Phase 17 doesn't touch them (C5).
- **Home today** (`src/app/page.tsx`) is a welcome and the security notices (Phase 3 D9). "Your work" was promised for this phase.
- **Users** have name, status, appearance and no title or photo. `Avatar` draws initials only. `anonymizeUser` exists (Phase 2).
- **Files:** `stored_objects` (random key, size, kind, checksum, scan, reference release) and the disk and S3 adapters exist (Phase 11). Photos aren't implemented; Phase 11 listed "profile photos" as left out.
- **Reuse:** `itemAccess` (every read path), `item_watches` (state `watching` or `muted`), the list view's columns and rows (Phase 14), `people-search`, `sbu.view-members` (`sbu-access.ts`), saved item search at `/search`.
- **Missing:** nothing records what a person viewed, and nothing lists a person's work other than search.
- `docs/accepted-risks.md`: ADMIN-001 (C2 below), ITEMS-001 (C3 below), DEV-001 unchanged.

## Port

Adapted from the Knowledge Hub's profile code (`src/modules/organization/profiles.ts`, `profile-rules.ts`, `src/app/api/people/[userId]/photo/route.ts`, `src/app/api/account/photo/route.ts`, `src/components/photo-upload.tsx`, `src/app/people/[userId]/page.tsx`), renamed and retested here.

| Copied | Changed | Left out |
|---|---|---|
| Title input rules (NFC, control characters, 1 to 100), PNG/JPEG/WebP up to 2 MB by bytes, never SVG, the photo route's headers (`nosniff`, sandbox CSP, `private, no-cache`, ETag), admin removal of an unsuitable title or photo, clearing on anonymize, the upload component | Photo bytes go through this product's `stored_objects` (scan, release) instead of a bare key on `users`. Recent work reads work items through `itemAccess`, not pages. SBUs shown as in the Knowledge Hub's C4 (only where the viewer may see members, or their own), using `sbu.view-members`. Audit names for this product | Rate limits (Phase 20), the Knowledge Hub's page-based recent work, spaces |

Nothing is imported from the other repository.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 15.1 wants "recently viewed" and "my boards and projects". Nothing records views, and recording one means a write on a page read. | **Add a small private `recent_views` table (D5). Record a view after an item or project page renders, never inside the read's transaction and never failing the page. Views aren't audited, aren't in live events and aren't shown to anyone but their owner.** | The feature can't exist without remembered views. Keeping them private, capped and unaudited keeps them a convenience, not a record of behaviour. |
| C2 | ADMIN-001: an organization admin signed in as a user could read that user's Home, including recently viewed items and watched items, and change their title and photo. | **Keep ADMIN-001 with its scope naming Home (the user's recent views and watches) and profile title and photo, and no new controls.** Separately, an organization admin may remove another person's title or photo directly, audited (D14). | Home shows only what the user can already view. Same reasoning as saved filters and dashboards (Phase 14 C6, Phase 16 C5). Direct removal is a moderation tool, not impersonation. |
| C3 | ITEMS-001: Home and profiles are new places where item keys and counts appear, and a stored recent view outlives the access that existed when it was made. | **Keep ITEMS-001 unchanged. Every list on Home and every "recent work" list on a profile uses `itemAccess` with the viewer's access at read time. An item the viewer can't view today is left out, with no placeholder and no "and 2 more". A recent view of a since-restricted item silently drops out.** The permission matrix compares a hidden and a missing item in each list. | Reveals nothing new. The viewer's access now decides, as in Phase 16 C1. |
| C4 | A photo has no work item, so "every download checks permission" (10.1) can't mean item access. | **Photos are shown to any signed-in, active person in the organization, through an authorized route, never public and never under `public/`. A missing photo, an anonymized person and another organization's person all give the same not found.** Same as people's names, which everyone already sees in pickers. | Matches Knowledge Hub D17 and README rule 8 (outside `public/`, every download authorized). |
| C5 | The working tree has uncommitted demo data tooling. | **Leave it alone. Phase 17 commits only its own files; the owner decides what to do with the demo tooling.** | It isn't in this phase. |

No conflict with `README.md` or an approved feature was found: 15.1 and 15.2 are built as written.

## Decisions for the owner

### Home (15.1)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | What does Home show? | **"Your work" at `/`, in this order: security notices (unchanged), Assigned to me, Reported by me, Watched, Recently viewed, My projects. Each section shows a short list, the viewable total and an "Open in search" link (Assigned, Reported, Watched). Empty sections say so in one line.** | 15.1 lists exactly these. Notices stay first because they are security-related. |
| D2 | Assigned to me? | **Unresolved items assigned to the viewer, by priority then due date, 10 rows, same rule as the dashboards' "Assigned to me" gadget (Phase 16 D21), sharing its query.** | One definition of "my work". |
| D3 | Reported by me? | **Items the viewer reported, newest first, 10 rows. Resolved items are included and shown as resolved.** | People return to what they reported, also to see it finished. |
| D4 | Watched? | **Items the viewer watches (state `watching`, not `muted`), most recently updated first, 10 rows.** | Follows Phase 13 D3. |
| D5 | Recently viewed? | **`recent_views`: person, kind (`item` or `project`), target ID, last viewed at. One row per person and target, updated on a repeat view. At most 50 rows per person, the oldest removed on each write. Home shows the latest 10 items the viewer can still view. Views are recorded for items opened on the item screen or side panel, and projects opened from any project page.** | 15.1. A cap keeps the table small at 100 users. Per-target rows avoid a growing log. |
| D6 | My boards and projects? | **Up to 8 projects the viewer can browse, those most recently viewed first (D5), then the rest alphabetically, each with links to its board (when the template has one), backlog (Scrum) and the project. A link "All projects" opens the project list. Archived projects don't exist yet (Phase 18) and will be left out then.** | "My" is what the person uses. Views already tell that, with no pinning to build. |
| D7 | Live updates? | **None. Home shows "Updated at" and a Refresh button, and refetches every 5 minutes while the tab is visible, as dashboards do (Phase 16 C3).** | Home spans every project; Phase 14 D15 and Phase 16 C3 kept cross-project screens off the live stream. |
| D8 | A default dashboard on Home? | **No. Home gets no dashboard; a link "My dashboards" goes to `/dashboards`.** | 15.1 doesn't list one, and Phase 16 deferred it only by saying Home is Phase 17. Easy to add later. |

### Profiles (15.2)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D9 | Where and who sees it? | **`/people/<userId>`, for any signed-in, active person in the organization. Never shows an email address. A deactivated person's profile shows "Deactivated". An anonymized person shows only a placeholder name. A missing ID and another organization's ID are the same not found.** | 15.2. People already see each other's names. |
| D10 | What does it show? | **Name, initials or photo, title, the SBUs, and recent work.** | 15.2. |
| D11 | SBUs shown? | **The person's SBUs the viewer may see the members of (`sbu.view-members`), plus all of the viewer's own profile's SBUs. Others are not mentioned.** | Same rule as the Knowledge Hub; membership is otherwise not public. |
| D12 | Recent work? | **Up to 10 items assigned to or reported by the person, most recently updated first, from items the viewer can view (C3). The heading says "Recent work you can see".** | "Recent work the viewer can see" (15.2). Two people see different lists. |
| D13 | Titles? | **Optional, 1 to 100 characters, plain text, cleaned as in the Knowledge Hub (NFC, control characters to spaces, trimmed). Edited by the person on their account page.** | Plain text keeps content rules simple. |
| D14 | Photos and moderation? | **PNG, JPEG or WebP up to 2 MB, recognized by their bytes, never SVG. Scanned when scanning is on. Stored through `stored_objects`; replacing or removing releases the old bytes. An organization admin with `users.manage` can remove another person's title or photo, audited. Anonymizing clears both.** | Phase 11 D2, D8 and the Knowledge Hub's D16, D17. |
| D15 | Where do photos and profile links appear? | **Photos: profile, account page, app bar, item screen (assignee and reporter), comments and Home. Boards, lists and cards keep initials. Names on the item screen and in comments link to the profile.** | Photos on every card mean a request per card for no gain. Initials stay the fallback everywhere, including when a photo fails to load. |
| D16 | Accessibility? | **Photos are decorative (`alt=""`), the name is always beside them. Every new screen passes axe in light and dark at 320 px. Home sections are headed lists with one landmark each.** | Phase 3 standards. |

### Data, access, audit, performance

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D17 | Permissions? | **No new codes. Home needs only an active account; each list filters by `itemAccess` and project browse. Profiles need an active account; title and photo edits are the person's own; removal needs `users.manage`.** | 12.2 has no profile or home permission. Code never checks role names. |
| D18 | Tables and columns? | **`users`: `title` (null or 1 to 100 characters), `photo_object_id` (reference to `stored_objects`), `photo_kind` and `photo_changed_at`, with a check that the photo columns are all set or all null. New table `recent_views`: organization, user, kind, target, viewed at, unique on (user, kind, target).** | D5, D14. |
| D19 | Indexes? | **Added only if the integration timings below miss, and then by `EXPLAIN` evidence: candidates are `work_items` on (assignee, updated at) and (reporter, updated at), and `recent_views` on (user, viewed at).** | Don't add indexes without measurement; the plan for Phase 16 did the same. |
| D20 | Audit? | **New audited events: `users.title-changed`, `users.photo-changed`, `users.title-removed`, `users.photo-removed`, each naming only the actor and the person. Never the title text, file name or photo. Views, Home loads and profile views aren't audited.** | Rule: audit never holds content. Changes to what others see on a profile are worth a record; reading Home is not. |
| D21 | Live events? | **None for Home. Changing a title or photo sends no event; other tabs see it on refresh.** | Nothing needs to be instant. |
| D22 | Performance? | **Measured in integration, for a person in many projects over a 5,000-item organization: Home within 1.5 seconds, a profile's recent work within 1 second. Pages need no more than a fixed number of queries, independent of the number of rows.** | The load test stays Phase 21. |
| D23 | Migration? | **One generated migration (`users` columns, `recent_views`), no backfill, tested over Phase 16 data.** | `CLAUDE.md`. |
| D24 | New packages? | **None.** | `image-size` and the file helpers exist from Phase 11. |

## Rules

- Every list on Home and every profile list uses `itemAccess` with the viewer's access at read time (C3).
- A profile never shows an email address, and never SBUs the viewer couldn't already see.
- A recent view stores only IDs and a time. No titles, summaries or text.
- No title text, file names or photo bytes in audit, logs, outbox, jobs or live events.
- Photo bytes never sit in `public/` or PostgreSQL, and every photo request is authorized.
- Screens use the shared components and theme tokens, never raw colors.

## In scope

1. Home sections and their queries, the recent views table and recording (D1 to D8, C1).
2. Profiles: screen, title, photo upload, moderation, anonymize clearing (D9 to D14).
3. Photo and profile links in the places named in D15.
4. Audit names, migration, ADMIN-001 update (D18, D20, D23, C2).

## Out of scope

Personal analytics (15.3, Later); a dashboard on Home (D8); pinned projects; archived projects (Phase 18); notifications about profile changes; people directory or org chart; photo cropping or resizing (Phase 11 D22 keeps files as uploaded); rate limits (Phase 20); anything from later phases, including placeholder tables.

## Tests

- **Unit:** title cleaning and limits; photo kind detection, SVG and oversize refusal; Home ordering rules (priority then due date, watched, recently viewed cap at 50 with oldest removed); SBU visibility rule for profiles.
- **Integration (real PostgreSQL):**
  - every Home section, with the open and restricted item and its subtask: included for a viewer who can view them, absent for one who can't;
  - a recent view of an item restricted afterwards disappears from Home;
  - a profile's recent work differs by viewer; SBUs shown or hidden by `sbu.view-members`;
  - title and photo: set, replace, remove, admin removal audited without content, anonymize clearing, stored bytes released, scanner refusal, never SVG;
  - the photo route: signed-out, other organization, anonymized and missing all give the same response; headers; ETag;
  - recording views doesn't fail or slow a page when it errors;
  - performance (D22); upgrade over Phase 16 data.
- **Permission matrix:** Home sections, profile, photo route, title and photo edits, admin removal, for every existing actor, hidden and missing compared exactly.
- **No content where it mustn't be:** audit, outbox, jobs, live events and logs hold no title text, file names or photo bytes after the browser run.
- **Browser:** a person sets a title and photo and sees them on their profile, app bar and an item; another person opens the profile and sees only the work they can view; the restricted bug is absent from Home and the profile for a reader without access, as the canonical scenario asks; recently viewed fills as items open; an admin removes an unsuitable photo; axe on every new screen in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 16 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No title text, file names, photo bytes or secrets in audit, outbox, jobs, live events, logs or the repository
- [ ] No raw colors; new screens use shared components
- [ ] ADMIN-001 scope updated after approval
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 17? |
|---|---|
| `next dev` timing near the 2-second live limit (Phases 5, 10, 11) | No, Home has no live updates |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No |
| "Count everything" at 550 ms (Phase 14) | No; Phase 21. Home totals use the same counting code |
| Archived projects should refuse changes | No; Phase 18 |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-17-Completion-Report.md`, with the same sections as before.
