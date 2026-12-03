# Phase 5: Work Items Core Implementation Plan

**Status: approved by the owner as recommended, 2026-12-02 (C1 to C8 and D1 to D28).**

## Purpose

Add work items: types (1.3 item types, 2.1), keys (2.2), standard fields (2.3), the description editor (2.4), subtasks (2.5), the item screen, a project list view, concurrent edits (2.9), history (9.3), restricted items (12.5, 12.6), access requests (12.7) and the live update stream (4.6), including closing streams when access ends (12.8, Phase 4 C7).

Everything here is built on Phase 4's permission engine. Item access is project access minus restrictions, in one SQL definition, so every later read path (board, backlog, search, reports, notifications, export) filters through it.

This phase isn't marked "port" in the roadmap, but `Project-Decisions.md` reuses proven Knowledge Hub code where it fits. What is taken is listed under "What is ported from the Knowledge Hub".

## Starting state, checked 2026-12-02

- `main` at `ea68c87`, clean. Phase 4 accepted, CI passed as reported by the owner.
- Migrations `0000` to `0004`. Tables from Phases 1 to 4, including `projects` (with `template`), `project_role_grants`, `project_role_permissions`, `audit_events` (with `sbu_id`), `account_notices` (five kinds) and `outbox_events`.
- `src/modules/permissions/project-access.ts`: `projectAccess(userId)` is the one SQL definition of project access, used by `requireProjectPermission`, `projectFilter` and `holdsOnProject`. All 13 project permission codes exist; only `project.browse` and `project.administer` are enforced.
- `audit_events` is append-only through a trigger (`0001`) and the runtime role's grants (`src/db/roles.ts`, `APPEND_ONLY_FOR_RUNTIME`).
- No rich text, no live updates, no in-app notifications (Phase 13), no files (Phase 11).
- Project screens: Overview ("No work items yet") and Settings (details, access, roles).
- `docs/accepted-risks.md`: ADMIN-001 (review trigger: work items, now) and DEV-001.
- Packages: no Tiptap. The Knowledge Hub uses Tiptap 3.35.0; 3.35.1 is current and MIT.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 2.3 lists status as a standard field, and `README.md` 4 puts a status on every item, but statuses and the transition command are Phase 6. CLAUDE.md forbids placeholders from later phases. | **No status in Phase 5. Phase 6 adds the status column, puts every existing item in its workflow's first status, and builds the transition command.** Screens show no status until then. | A status without a workflow would be changed outside the transition command, which the rules forbid. A backfill in Phase 6 is one statement. |
| C2 | 2.3 also lists components and fix versions (Phase 15), estimate (story points or hours, chosen per project in Phase 8 by 5.5; time estimates Phase 12) and parent (epic parents are hierarchy, Phase 9). | **Phase 5 builds summary, description, type, priority, assignee, reporter, labels, due date, parent for subtasks only (2.5), created and updated. Each later phase adds its own field.** | Each of those fields depends on a feature its phase builds. Subtasks are in 2.5, so their parent is here. |
| C3 | 2.4 lists images and mentions. Images need files (Phase 11, 10.4); a mention's notice needs notifications (Phase 13). | **The Phase 5 editor has headings, lists, tables, code, links, mentions and task checkboxes, without images. Mentions are stored by person ID and shown by name; nobody is notified until Phase 13. Phase 11 adds images as editor schema version 2.** | Images can't be stored without files. A mention is useful as a reference before notices exist, and old content stays readable when the schema grows (`README.md` 4). |
| C4 | 2.1 lets organization admins add item types (this phase), but the roadmap puts 16.2 (global lists: types, priorities, resolutions, link types) in Phase 20. | **Build adding and renaming item types now, under 2.1. Priorities are a seeded, organization-owned list (Highest, High, Medium, Low, Lowest) that can't be edited until Phase 20 (16.2).** Resolutions and link types stay in Phases 6 and 9. | 2.1 is approved for this phase. Priorities need a list to exist, but no approved feature asks to edit them before 16.2. |
| C5 | 12.6 notifies the reporter when an admin removes a restriction, and 12.7 sends access requests to project admins, but notifications arrive in Phase 13. | **Both use account notices (new kinds `item_restriction_removed` and `item_access_requested`), shown until dismissed, and an email through the outbox when email is on, as Phase 4 C2 did. Project admins also get a Requests list in project settings, with a count.** Phase 13 moves them onto notifications (11.2 lists access requests). | The pattern exists and is tested. Requests need a place to be answered, not only a notice. |
| C6 | 12.7 sends requests to project admins only, but 12.6 says they can't open a restricted item or add someone to its restriction. For a restricted item, their only answer would be removing the restriction for everyone. | **A request for a restricted item also goes to the person who last set its restriction, if they can still edit the item. They can add the requester.** Project admins still get every request. | Same problem and answer as the Knowledge Hub (its Phase 4 C5). This extends 12.7, so it needs your decision. |
| C7 | ADMIN-001's review trigger is work items. An organization admin signed in as a user through a reset link sees and changes that user's items, including restricted ones the user is allowed into. | **Keep ADMIN-001 accepted, with its scope updated to name work items and restricted items, and no new controls.** | The admin still sees no more than the user, and every step is audited and noticed. Same reasoning as Phase 4 C8. |
| C8 | Keys are sequential (2.2), so a person who sees `WEB-7` and `WEB-9` can infer that `WEB-8` exists, even when it is restricted. 12.7 asks that hidden and missing items look the same. | **Accept it and record ITEMS-001: the existence of a number can be inferred, never anything about the item. Every response for a hidden item stays identical to a missing one.** | 2.2 requires sequential, never-reused numbers. Random gaps would break 2.2 and only hide a count. |

## Decisions for the owner

### Item types, keys and fields

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How are item types stored? | **`item_types` per organization: name, icon (from a fixed set of our own icons), level (`standard` or `subtask`) and whether it is built in. Seeded with Epic, Story, Task, Bug (standard) and Subtask (subtask). Organization admins add and rename types; built-in types can be renamed, not removed. No type is ever deleted in v1.** | 2.1 and C4. Deleting a type in use would need a move of every item; nothing asks for it. |
| D2 | Which types does a project use? | **`project_item_types`. From the template (1.3, Phase 4 C3): Scrum and Kanban get all five built-in types; Basic gets Task, Bug and Subtask. The migration applies it to existing projects. Project admins turn types on and off in settings; turning one off stops new items of that type and leaves existing ones unchanged. At least one standard type stays on.** | 2.1 and Phase 4 C3. Basic has no backlog or board, where epics matter most; admins can add Epic. |
| D3 | Item numbers? | **A counter column on `projects` (`item_counter`), incremented in the create transaction. Unique index on (project, number).** | 2.2. One row update, never reused, settled by the database when two people create at once. |
| D4 | Item addresses? | **`/items/{KEY}-{number}`, such as `/items/WEB-12`, entered in any case. A missing project, a project the reader can't browse, a missing number and a restricted item all give the same 404 page.** | The key already names the project. Redirects for changed keys come with 1.7 and 2.8 (Phase 18). |
| D5 | Summary and labels? | **Summary: plain text, 1 to 255 characters, trimmed. Labels: up to 20 per item, each 1 to 50 characters of letters, digits, `-`, `_` and `.`, matched without regard to case and shown as first typed in the project. Suggestions come only from items the reader can view.** | Labels from restricted items would reveal them. |
| D6 | Priority, assignee, reporter, due date? | **Priority from the seeded list, Medium by default. Assignee: optional, someone who holds `items.be-assigned` on the project and could view the item; changed with `items.assign`. Reporter: the creator, not changeable in v1. Due date: a date without time.** | 12.2 has no permission for changing reporters. A due date is a calendar day, not an instant. |
| D7 | Who can find people in the pickers? | **Anyone with `items.assign` (assignee) or `items.edit` (mentions, restriction) can search, by name, the active people who can browse the project: at least 2 characters, at most 10 results, name only, no email.** | Phase 4 C5 kept the organization-wide search for administrators. Project members only see people already in the project. |
| D8 | Subtasks? | **Created from the parent's screen, with a subtask-level type, in the parent's project. The parent must be standard-level; a subtask has no subtasks. The parent can't be changed in Phase 5.** | 2.5. Changing parents and epic children come with hierarchy (Phase 9). |
| D9 | Changing type? | **Only between types of the same level that the project uses.** | Changing level would turn an item into a subtask or back, which is a move (2.8 territory). |
| D10 | Which permissions does Phase 5 enforce? | **View: `project.browse` and not restricted. Create and create subtasks: `items.create`. Summary, description, type, priority, labels, due date and restriction: `items.edit`. Assignee: `items.assign`. Comment, attach, log work, delete, sprints and releases stay unenforced until their phases.** | 12.2. |

### Description editor

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D11 | Stored format? | **Tiptap JSON in `description` (JSONB), with `description_schema` (version 1). The server parses every save against the version 1 schema, refusing unknown nodes, marks or attributes, and anything over 256 KB or 50 levels deep.** | `README.md` 4. 256 KB of JSON is far more text than a description needs, and bounds history rows (D19). |
| D12 | What is allowed? | **Paragraphs, headings 1 to 4, bold, italic, underline, strike, inline code, bullet and numbered lists, task lists, code blocks with a language from a fixed list, tables (up to 100 rows and 20 columns), horizontal rules, hard breaks, links (`http`, `https`, `mailto` only) and mentions (a person ID).** | 2.4 without images (C3). A Knowledge Hub address is a plain link (18.1). |
| D13 | Rendering? | **The server turns the JSON into React elements; no HTML strings, no `dangerouslySetInnerHTML`. Links get `rel="noopener noreferrer nofollow ugc"` and open in a new tab. Mentions show the person's current name, or "Former user".** | React escapes all text. Names are looked up at read time so anonymizing works. |
| D14 | Editing? | **The description is edited in place with Save and Cancel, not saved on every keystroke. Pasted HTML is reduced to the schema in the browser and checked again on the server.** | One save is one history row. The server never trusts the browser. |

### Concurrency, history and live updates

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D15 | Two people editing at once (2.9)? | **Each save sends one field with the value the browser last showed. Under a row lock, the server compares it with the current value; if they differ, the save is refused with "Someone else changed this field" and the current value. Saves to different fields both succeed. `version` still increases with every change.** | 2.9 asks for per-field conflicts, which one item version can't give. |
| D16 | Idempotency? | **Creating an item or subtask takes an idempotency key from the form (`README.md` 7.5), through the existing `run-idempotent`.** | A retried create must not make two items. |
| D17 | How does the stream work? | **Server-sent events at `/api/live`, opened for one project (list screen) or one item (item screen), after checking the reader can view it. One listening PostgreSQL connection in the web process. Commands call `pg_notify` inside their transaction, which PostgreSQL delivers only on commit, with the project ID, item ID and change type. Before each event, the server rechecks which open streams can view that item.** | `README.md` 3 and 7.4. Notifying inside the transaction can't be lost between commit and send, and nothing is sent for a rollback. |
| D18 | What happens when access changes? | **Triggers on users, sessions, SBU and group memberships, groups, grants, role permissions and item restrictions send a content-free access notice. Every open stream is then rechecked: one that lost its project or item gets `access.lost` and is closed. A full recheck also runs every 15 seconds and whenever listening reconnects. A list stream gets `project.refresh`, with no item ID, when an item it might show becomes restricted.** | 12.8 and Phase 4 C7. Triggers mean no command can forget. The periodic check covers missed notices and fails closed. Same design as the Knowledge Hub's Phase 5 D8 and D9. |
| D19 | What do events carry and what do screens do? | **IDs and a change type only. The item screen refetches through the normal read path; a field being edited is kept and marked "Changed by someone else" instead of being overwritten. The list refetches its current page. Limits: 10 streams per session, a heartbeat every 25 seconds, and the browser reconnects and refetches after a gap.** | `README.md` 3. Overwriting a field mid-edit would lose someone's words. |
| D20 | What does history keep (9.3)? | **`work_item_history`: item, who, when, a change ID shared by one save, the field, and from and to values as JSON (IDs for people, types and priorities, the full JSON for descriptions). Creation is one row. Restriction changes are recorded as "restricted", "restriction changed" or "restriction removed", without who is in it. Append-only by trigger and runtime grants, as `audit_events`.** Shown on the item screen, newest first, to anyone who can view the item. | 9.3 and `README.md` 7.2. Keeping old descriptions lets people see what was overwritten. Restriction members aren't shown to people who aren't project admins. |

### Restricted items and access requests

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D21 | How is a restriction stored and applied? | **One restriction per item: a list of people and groups (`work_item_restrictions`, `work_item_restriction_members`). A person can view the item only if they can browse the project and are listed, directly or through a group (an SBU group only while they are in the SBU). Subtasks have no restriction of their own and follow their parent's.** Restrictions remove every item permission, not only view. | 12.5 and `README.md` 6. One set is enough when restrictions aren't inherited down a tree, as Knowledge Hub pages are. |
| D22 | One definition of item access? | **`itemAccess(userId, scope)` in `permissions`, built on `projectAccess`, used by `requireItemPermission`, `itemFilter` and the live stream. Scope (all, one project or one item) changes only how much work is done, never the answer.** | Phase 4 D21. A test compares single checks with list filters. |
| D23 | Who can restrict, and to whom? | **Anyone with `items.edit` on the item. They choose people who can browse the project and groups that hold a role on it or that they belong to. They must stay included after the change. Restricting can be done while creating the item.** | 12.5. Restricting at creation avoids a moment when the item is visible and sent to streams. |
| D24 | What do project admins see? | **A Restricted items list in project settings: key, type, reporter, restricted since and by whom, without summary. Removing a restriction from there is audited and tells the reporter (C5).** | 12.6 and 16.3. Admins can judge without reading it. |
| D25 | Access requests? | **The 404 page for an item address offers "Request access" with an optional note of up to 500 characters. The response is always the same. A request is stored only if the item exists and the person can't view it; one open request per person and item, 20 open per person. Project admins (and C6) see the requester, the item's key and the note, and the summary only if they can view it. They dismiss it or open access settings or the restriction; it closes when the requester gains access.** | 12.7. The fixed response and the limit stop it being used to probe. |

### Screens, audit and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D26 | List view? | **A Items screen per project: key, type, summary, priority, assignee, reporter, due date and updated, sortable by each, 50 a page, counting only visible items. Choosing columns and filtering wait for Phase 14 (8.5).** | Phase 5 needs a way to find items; 8.5 owns the full list view. |
| D27 | Audit? | **Audit item type and project type changes, setting, changing and removing restrictions (with who removed whose, IDs only), access requests and their outcome. Ordinary field edits are recorded in history, not audit. No summaries, descriptions, labels or names in audit, outbox or logs.** | 16.3. History is the record of item changes; audit is for access and administration. |
| D28 | New packages? | **`@tiptap/core`, `@tiptap/pm`, `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-list`, `@tiptap/extension-table`, `@tiptap/extension-mention` and `@tiptap/suggestion` at 3.35.1, all MIT (checked 2026-12-02). No paid extensions. Live updates use the existing `postgres` package's `listen`.** | 2.4 and `README.md` 2. Same family as the Knowledge Hub. |

## What is ported from the Knowledge Hub

| Copied and renamed | Changed | Left out |
|---|---|---|
| The content validator's structure and its checks for marks, links, code languages, lists and tables (`modules/pages/content*.ts`); the editor setup and toolbar for those nodes (`components/editor/`); the restriction member tables, the "can't lock yourself out" rule and the request flow with its fixed response (`modules/pages/restrictions.ts`, `access-requests.ts`); the access-change triggers and periodic recheck (its Phase 5 D8 and D9) | One schema version without macros, panels, media, embeds, diagrams or comment marks; one restriction set per item, no inheritance down a tree and no edit restrictions; requests on account notices (C5); live updates as server-sent events in the web process instead of a collaboration server | Live co-editing (Yjs, Hocuspocus), drafts and publishing, page versions, macros, templates, Markdown import, emoji, file nodes |

## Tables

| Table | Purpose |
|---|---|
| `item_types` | Organization, name, icon, level, built in |
| `project_item_types` | Project, item type |
| `priorities` | Organization, name, rank, color token (seeded) |
| `work_items` | Project, number, type, summary, description and schema, priority, assignee, reporter, parent, due date, version, created, updated |
| `work_item_labels` | Item, label |
| `work_item_restrictions` | Item, set by, set at |
| `work_item_restriction_members` | Item, exactly one of person or group |
| `work_item_history` | Item, project, actor, change ID, field, from, to, when (append-only) |
| `item_access_requests` | Item, project, requester, note, state, resolved by and when |

Also: `projects.item_counter`; two notice kinds (C5); the append-only and access-notice triggers (D18, D20), written with `drizzle-kit generate --custom`; history added to the runtime role's append-only list. Check constraints on summary length, label format, levels, one kind of restriction member and request state. The subtask rules (D8) cross rows, so they are checked in the command and tested.

## Screens

On Phase 3's shell and shared components, each joining `look-and-feel.spec.ts`:

- **Project sidebar:** Overview, Items, Settings.
- **Items:** the list (D26) with Create item.
- **Create item:** type, summary, description, priority, assignee, labels, due date, and optional restriction.
- **Item:** key and type, summary edited in place, description editor, a details panel (priority, assignee, reporter, labels, due date, created, updated), subtasks with Create subtask, parent link for a subtask, a restricted badge with the restriction dialog, and a History tab.
- **Not found or no access:** with Request access (D25).
- **Project settings:** adds Item types, Restricted items and Requests (with a count).
- **Administration:** Item types for organization admins.
- **Account:** the two new notice kinds.

## Rules

- Every item read goes through `itemAccess`; every change locks the item row, checks the actor in the same transaction and writes history with it.
- Content is validated on the server. No raw HTML.
- Hidden and missing items give identical responses, everywhere.
- Live events carry IDs only, are delivered after commit and rechecked per reader.
- Audit, outbox and logs hold IDs and codes only.

## In scope

1. The tables and triggers above, in generated migrations, with the template backfill for existing projects (D2).
2. Item types and priorities (D1, D2, C4), items, keys, fields and subtasks (D3 to D10).
3. The description editor and renderer (D11 to D14).
4. Field-level conflicts, idempotent create and history (D15, D16, D20).
5. The live stream and access-change closing (D17 to D19).
6. Restrictions and access requests (D21 to D25, C5, C6).
7. The screens above.
8. ADMIN-001 updated and ITEMS-001 recorded, if C7 and C8 are approved.

## Out of scope

Statuses, transitions and resolutions (Phase 6); boards (Phase 7); backlog, ranks, sprints and estimates (Phase 8); epic children, links and timeline (Phase 9); custom fields (Phase 10); images and attachments (Phase 11); comments, activity and work logs (Phase 12); notifications and watching (Phase 13); search, filters, chosen columns and bulk edit (Phase 14); components and versions (Phase 15); moving, cloning, deleting, trash and key redirects (Phase 18); editing priorities (Phase 20).

## Tests

- **Unit:** content schema (every node and mark, refused attributes, bad link schemes, size and depth limits, JSON from the editor round trip); label rules; subtask and type-change rules; restriction "can't lock yourself out"; per-field conflict comparison; live event routing.
- **Integration:** `itemAccess` against every kind of grant, restriction by person, by organization group and by SBU group after leaving the SBU, subtasks following parents, and inactive accounts; list filters agree with single checks; key allocation under simultaneous creates; idempotent create; per-field conflicts; history rows for every field and their append-only refusal as the runtime role; restriction commands and admin removal with audit, notice and outbox; access requests for existing, missing, restricted and already visible items giving the same response, and the limits; label suggestions not leaking restricted labels; the live stream delivering only to readers who can view, nothing on rollback, and closing on removal from an SBU, group, grant, restriction or session end; migration over Phase 4 data with the template backfill.
- **Permission matrix:** every new operation (item read, list, history, create, each field edit, restrict, requests, pickers, live stream) for the Phase 4 actors plus a person in and out of a restriction, a group in a restriction and a project admin outside it. Hidden and missing responses compared exactly.
- **Browser:** create an item with a formatted description and a subtask; two browsers on one item each see the other's edit within two seconds; a conflicting edit to the same field is refused with the current value; restricting an item removes it from another member's open list and item screen; that member requests access and the admin sees the request; removal from the SBU closes the open stream; pasting HTML with a script keeps only the text; axe on every new screen in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; migrations reviewed and applied over Phase 4 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No summary, description, label, name or token in audit, outbox or logs
- [ ] New packages' licenses checked; no paid Tiptap extensions
- [ ] No raw colors; new tokens pass the contrast test
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 5? |
|---|---|
| The owner role is a PostgreSQL superuser | No, Phase 22 |
| `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |
| Integration tests leave `auralith_projects_seed_test` | No |
| Is the GitHub repository private? | No, but please confirm when convenient |
| `CLAUDE.md`'s Commands section still says "planned" | No; I can update it in this phase if you like |
| Cold-start browser test failures from Phase 4 | Watched; reported if they return |

## Required Phase Completion Report

`docs/Phase-5-Completion-Report.md`, with the same sections as before.
