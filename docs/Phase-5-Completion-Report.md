# Phase 5 Completion Report

**Status: accepted by the owner, 2026-12-03. Committed as `57b2845`; CI passed.**

## Summary

The product now has work items: item types, priorities, items and subtasks with keys, a rich-text description, per-field editing with conflict detection, history, live updates, restricted items and access requests.

- People with "create items" make items and subtasks with a formatted description, priority, assignee, labels, a due date and, optionally, a restriction.
- Each field is edited in place. A save sends the value the screen last showed, and if someone else changed that field first, nothing is saved and the current value is shown.
- Item and list screens update live. Events carry IDs only, are delivered after commit and are checked per reader. Streams close when access ends.
- Restricted items are visible only to the people and groups listed. Project administrators see a list of them without summaries and can remove a restriction, which tells the reporter.
- People who reach an item they can't see can ask for access. The answer is always the same.
- Organization admins add and rename item types; project admins choose which ones their project uses.

C1 to C8 and D1 to D28 were built as approved on 2026-12-02. Details and differences decided while building are under Architectural decisions.

The content validator is adapted from the Knowledge Hub's, without its macros, panels, media, embeds or diagrams. The live hub follows the Knowledge Hub's Phase 5 design (D18). Both were rewritten here, not imported. Everything else is new.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. New packages (D28): `@tiptap/core`, `@tiptap/pm`, `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-list`, `@tiptap/extension-table`, `@tiptap/extension-mention` and `@tiptap/suggestion`, at exactly 3.35.1. With their dependencies they add 54 packages, all MIT. No paid extensions.

## Policies

- **One definition of item access.** `itemAccess(userId, scope)` in `src/modules/permissions/item-access.ts` is `projectAccess` minus restrictions. A restriction removes every item permission from people it leaves out. A subtask follows its parent's restriction. A group in a restriction counts the same way as for project access: an SBU group only while the person is in the SBU. `requireItemPermission`, `itemFilter` (lists, counts, label suggestions, subtasks, the parent link), `holdsOnItem` (assignees, requests) and the live hub all use it. The scope (all, one project, one item) changes how much is read, never the answer.
- **Hidden and missing are the same.** A missing item, an item in a project the reader can't browse, a missing number and a restricted item all give `not_found` with the same message, and the item address shows the same "Item not found" screen. Malformed keys and ones in lower case are handled before any lookup (lower case redirects to the canonical key). Hidden items aren't counted in lists.
- **Restricting.** Anyone with "edit items" may restrict, choosing people who can browse the project and groups that hold a role on it or that they belong to. They must still be able to edit the item afterwards, or the change is refused. Restricting can be done while creating, so the item is never visible to others or sent to their streams.
- **Live updates.** Commands call `pg_notify` inside their transaction, so nothing is sent before commit or for a rollback. The hub keeps one listening connection per web process. For each event it asks, in one query, which open streams' readers can view the item. A list whose reader can't see a newly restricted item gets a content-free `project.refresh`. Triggers on the 11 tables that decide access send a content-free notice. Every stream is then rechecked and closed with `access.lost` if its reader lost access. A full recheck also runs every 15 seconds and after reconnecting. Each session may hold 10 streams.
- **Content.** Descriptions are Tiptap JSON, checked on the server against schema version 1 on every save. Unknown nodes, marks or attributes are refused, as are links other than `http`, `https` and `mailto`, more than 256 KB, more than 50 levels and tables over 100 rows by 20 columns. Some attributes the editor adds and the schema doesn't keep are dropped, not refused: link target, rel and class; mention label; list type; cell alignment. Descriptions are shown as React elements; there is no HTML string anywhere. Links are checked again when shown.
- **History** is append-only by trigger and by the runtime role's grants, as `audit_events`. One save is one change with one row per field. Restriction changes say only "restricted", "changed who can see it" or "removed".
- **Audit** covers type changes, project type choices, restrictions (with member IDs), admin removals (with the reporter's ID) and access requests with their outcome. Audit, outbox and notices hold IDs and codes only: no summaries, descriptions, labels, notes or names (D27).
- **Notices (C5).** An admin removing a restriction tells the reporter. A request tells the project's administrators and, for a restricted item, whoever set the restriction if they can still edit it (C6). Each gets an account notice, and an email through the outbox when email is on, with fixed text only.

## Architectural decisions

As approved in `docs/Phase-5-Work-Items-Implementation-Plan.md`. Details decided while building, including four differences from the plan's wording:

- **History is a section, not a tab.** The item screen shows History below Subtasks, newest first, up to 500 rows. A tab would hide it behind a click with nothing else to switch to until comments arrive in Phase 12.
- **The project sidebar says Summary, Items, Settings.** The plan said "Overview"; the existing Phase 4 link is labeled Summary, and I kept it. The Summary screen now lists the five most recently updated items in place of "No work items yet".
- **Settings has tabs:** Details and access, Item types, Restricted items and Requests (with the open count).
- **Restricting while creating offers people only.** The form has "Only me and the people I choose" with a person picker. Groups are added from the item's "Who can see this item" panel once it exists, which lists the groups that may be chosen.
- **Per-field saves are server actions called from components.** A new `runCall` in `src/http/run-action.ts` gives them the same origin check, actor lookup and safe messages as form actions. Pickers and label suggestions use it too and return nothing on any refusal.
- **Editing keeps its baseline.** A field remembers the value shown when editing began. If the item changes meanwhile, the field is marked "Changed by someone else" and keeps the typed words. Saving then is refused as a conflict, and the next save is checked against the new value. Type and priority save when chosen.
- **The create form's idempotency key** is a UUID made by the server for each form shown (D16). A failed create rolls back, so the key can be used again.
- **Earlier descriptions** can be opened from History, rendered the same way. Mentions in them show as "@someone", since their names aren't loaded.
- **Requests** can be dismissed by project administrators and by whoever set the restriction. Only the latter can add the requester (C6). A project administrator is pointed to Details and access, or to Restricted items.
- **Page heading.** `Page` gains an optional `heading`, so the item screen's h1 is the summary edited in place.
- **Editor toolbar** buttons keep the editor's focus and selection when clicked, so typing continues where it was.

## Migrations

| Migration | Contents |
|---|---|
| `0005_work_items` | Tables `item_types`, `priorities`, `project_item_types`, `work_items`, `work_item_labels`, `work_item_restrictions`, `work_item_restriction_members`, `work_item_history`, `item_access_requests`; `projects.item_counter`. Checks on names, icons, levels, built-in keys, summary, description, parent, labels, history fields, request state, note length and one member per row. Unique indexes on type names (case-folded) and built-in keys per organization, priority names and ranks, item numbers per project, labels per item (case-folded), restriction members, and one open request per person and item. The `account_notices` kind check gains `item_restriction_removed` and `item_access_requested`. Generated. |
| `0006_work_item_triggers_and_seeds` | Append-only triggers on `work_item_history`. `notify_access_change()` and statement triggers on the 11 access tables. Seeds the five built-in types and five priorities for existing organizations, and turns on each existing project's template types (D2). Custom (`drizzle-kit generate --custom`). |

Reviewed and applied with `npm run db:migrate` to the development database, which held Phase 4 data. `db:generate` reports no changes. PostgreSQL shortens identifiers to 63 bytes, so the foreign key `work_item_restriction_members_item_id_work_item_restrictions_item_id_fk` is stored shortened. Drizzle compares with its snapshot, not the database, so it reports no drift. The runtime role is append-only on `work_item_history` (`APPEND_ONLY_FOR_RUNTIME`), and the integration tests ran as that role.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's 4 moderate findings |
| `npm run test:unit` | 396 passed (21 files) |
| `npm run test:integration`, as the runtime role | 1,390 passed (18 files) |
| `npm run test:e2e` against `next dev` | 31 passed. Every file passed; `accounts.spec.ts` passed in a separate run after its timeout fix (see the next row) |
| `npm run test:e2e` with `CI=1` against the production build | 31 passed, with no retries. Live updates work through the production server's compression |
| Cold-start browser failures | They came back on `next dev`: the sign-in page reloaded itself in a loop. Logging it showed "Fast Refresh rebuilding" followed by a full reload, over and over. Deleting the stale `.next/dev` cache stopped it, and it hasn't come back. This is probably the cause I didn't find in Phase 4. The page-list test in `accounts.spec.ts` then hit its 30-second limit, because a cold dev server compiles 25 pages on first visit; it now has 120 seconds, as the screen-loop tests in `look-and-feel.spec.ts` already did |
| `db:generate` | No changes; migrations reviewed |
| Permission matrix | `item-matrix.test.ts`: 32 operations for 15 kinds of actor. That is 22 work item operations and the 2 live streams on an open item, plus 8 operations on a restricted item. The actors are Phase 4's 14 plus a member outside the restriction. It also checks that lists agree with single checks for every reader, and compares hidden and missing items exactly (7 operations for 5 readers, by ID and by key) and after removal from the SBU. 530 tests. It fails if an operation is exported without an entry |
| Rules broken on purpose | Making subtasks ignore their parent's restriction failed 1 test. Ignoring groups in restrictions failed 11. Sending item events to list readers who can't view the item failed 2. Suggesting labels from hidden items failed 8. Each was reverted, and the files were compared with copies |
| Names in audit, outbox and logs | After the production browser run, none of the 68 audit rows held a summary, description, label, note or name the tests typed. The browser runs wrote no outbox rows (email is off there). The integration tests check the outbox payloads for both notice kinds. The web server's output from both browser runs held none of them either |
| Theme tokens | No new tokens. Item and priority colors use the existing `accent`, `success`, `info`, `warning`, `danger` and `muted` tokens; the raw-color test passes |
| Atlassian names, icons, colors or copy | None in the changed and new files outside `docs/`. Type icons are Lucide icons in our theme colors |
| Licenses | The 8 Tiptap packages and the 46 packages they bring are MIT |
| Secrets | None in the changed and new files |
| CI | Passed on GitHub Actions for `57b2845` |

## Tests executed

- **Unit:**
  - Content schema (`content.test.ts`): every node and mark, refused attributes, bad link schemes, size, depth and table limits, and JSON from the real editor going through the parser unchanged.
  - Item rules (`item-rules.test.ts`): summaries, type names, labels, due dates, keys, subtask and type-change rules, and per-field comparison (labels as sets).
  - Live routing (`live-rules.test.ts`): which streams an event concerns and what each reader gets.
- **Integration:**
  - Work items (31 tests):
    - access through every kind of grant, and restrictions by person, organization group and SBU group after leaving the SBU;
    - subtasks following their parent, and inactive accounts;
    - keys under simultaneous creates, and idempotent create;
    - per-field conflicts, and history for every field, refused as the runtime role;
    - restriction commands, and admin removal with audit, notice and outbox;
    - access requests: the same answer for existing, missing, restricted and visible items, and the limits;
    - label suggestions that don't leak, item types, and project types.
  - Live hub (8 tests): opening needs view access, with hidden and missing alike; the limit of 10. Delivery after commit, nothing on rollback, and only to readers who can view. Closing an item screen restricted away, and the parent's screen hearing of a subtask. Closing on SBU removal, an ended session and a full recheck.
  - Migration over Phase 4 data (`phase-5-upgrade.test.ts`): Phase 4's migrations, then data, then Phase 5's. Checks types, priorities and each template's project types.
  - The seed creates the built-in types and priorities, and the table list includes the new tables.
  - The permission matrix, and every earlier test.
- **Browser (`work-items.spec.ts`):**
  - A member creates an item with bold text and a list, priority and labels, then a subtask from it. A lower-case address redirects.
  - Two browsers on one item each see the other's summary and priority change within two seconds.
  - A conflicting summary edit keeps the typed words, is marked "Changed by someone else" and is refused. A different field saves.
  - Pasting HTML with a script, an `onerror` image, a `javascript:` link and an iframe keeps only the text, with no script run.
  - Restricting removes the item and its subtask from another member's open list, and closes their open item screen within two seconds.
  - That member requests access. The admin sees the request without the summary, and the restricted list. The restricter adds the member, who can then open it.
  - Removing a member from the SBU closes their open stream.
- **Accessibility:** every new screen passes axe in both modes and at 320 px:
  - items, create item, the item screen, Item not found and the open description editor;
  - the three settings tabs and administration's item types.

## Screenshots

The look-and-feel test saves every screen, including the new ones, the item-not-found screen and the open editor, in both modes and at phone width. They aren't committed. To make them again:

```text
$env:SCREENSHOT_DIR = "<folder>"; npm run test:e2e
```

## Not tested

- Large numbers of items and restrictions. The access query is indexed on every join column; list performance is measured in Phase 21.
- More than one web process. Each process listens for itself, so it should work, but only one was run.
- Screen readers by hand, Windows high-contrast mode, and browsers other than Chromium, as in earlier phases.
- Emailed item notices through a real SMTP server. The outbox rows are tested.

## Files changed

New:
- Docs: `docs/Phase-5-Work-Items-Implementation-Plan.md`, this report.
- Migrations: `drizzle/migrations/0005_work_items.sql`, `0006_work_item_triggers_and_seeds.sql` and their snapshots.
- Schema: `src/db/schema/work-items.ts`.
- Modules: `src/modules/work-items/` (`item-rules`, `content`, `history`, `item-types`, `work-items`, `restrictions`, `access-requests`, and the unit tests), `src/modules/live-updates/` (`live-events`, `live-rules` and its test, `live-hub`), `src/modules/permissions/item-access.ts`, `src/modules/auth/notice-kinds.ts`.
- HTTP: `src/http/live-response.ts`, `src/app/api/live/route.ts`.
- Components: `src/components/` (`item-icons`, `rich-text`, `editor/extensions`, `editor/rich-text-editor`, `item-fields`, `item-history`, `person-picker`, `restriction-editor`, `create-item-form`, `live-refresh`, `request-access-form`, `settings-tabs`).
- Screens and actions: `src/app/items/` (actions, `[key]/page.tsx`, `[key]/not-found.tsx`), `src/app/projects/[key]/items/`, `src/app/projects/[key]/settings/` (`item-types`, `restricted`, `requests`), `src/app/admin/item-types/`.
- Tests:
  - helpers: `tests/helpers/items.ts`, `tests/helpers/item-accounts.ts`;
  - integration: `tests/integration/work-items/`, `tests/integration/live-updates/`, `tests/integration/permissions/item-matrix.test.ts`, `tests/integration/database/phase-5-upgrade.test.ts`;
  - browser: `tests/e2e/work-items.spec.ts`.

Changed:
- Schema: `src/db/schema/` (`projects`, `account-notices`, `index`), `src/db/roles.ts`, the migration journal.
- Organization setup and permissions: `ensure-organization.ts` (seeds), `organization-permissions.ts` (`item-types.manage`), `project-access.ts` (optional scope).
- Projects and groups: `projects.ts` (template types on create), `groups.ts` (deleting a group removes it from restrictions).
- Auditing and notices: `audit-event-definitions.ts`, `account-events.ts`, `account-emails.ts`.
- HTTP: `page-data.ts`, `run-action.ts`.
- Components: `signed-in-page`, `project-sidebar`, `nav-items`, `app-bar`, `admin-sidebar`; `globals.css` (rich-text styles).
- Screens: the project summary and settings pages.
- Packages: `package.json`, `package-lock.json`.
- Tests:
  - helpers: `tests/helpers/projects.ts`, `tests/helpers/look-accounts.ts`;
  - integration: `migrations-and-seed.test.ts`;
  - browser: `accounts.spec.ts`, `look-and-feel.spec.ts`.
- Docs: `docs/accepted-risks.md`.

## Risks

- **ITEMS-001 recorded (C8):** sequential keys show that a number exists, never anything about the item.
- **ADMIN-001 updated (C7):** its scope now names work items and restricted items, kept with no new controls. Its next review is comments, attachments and notifications (Phases 11 to 13). DEV-001 is unchanged.
- **Who can see a restricted item.** A project administrator outside a restriction can't see the item, but can remove the restriction. That is audited, and the reporter is told (12.6).
- **Notices to the restricter.** An access request for a restricted item notifies whoever set the restriction, which tells them someone asked. It doesn't say who, or for which item, until they open it.

## Remaining issues

- Phase 6 adds statuses, putting every existing item in its workflow's first status (C1). Phases 8, 9, 11, 12, 13, 15 and 18 add the remaining fields and features in C2 and C3.
- `next dev` printed "The destination stream errored while writing data" twice, during the look-and-feel test that reloads pages to change appearance. The tests passed, and the production run printed nothing. I didn't find which response it was.
- From earlier phases:
  - the owner role is a PostgreSQL superuser, and `db:migrate` and `admin:create` use development dependencies (Phase 22);
  - integration tests leave `auralith_projects_seed_test`, and now `auralith_projects_upgrade_test`;
  - please confirm that the GitHub repository is private;
  - `CLAUDE.md`'s Commands section still says the commands are "planned".

## Next-phase readiness

Ready to plan Phase 6 (statuses and workflows) after owner review. The transition command should lock the item through `requireItemPermission` with `items.transition`. It should write history with `writeHistory` and announce changes with `announceItemChange`. Every new operation joins `item-matrix.test.ts`.
