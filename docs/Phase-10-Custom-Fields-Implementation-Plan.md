# Phase 10: Custom Fields Implementation Plan

**Status: approved by the owner as recommended, 2026-12-03 (C1, C2 and D1 to D22). The owner also asked for the carried-over matrix change: an epic and a restricted child in the matrix project.**

## Purpose

Add custom fields (area 7):

- the eleven field types (7.1);
- fields created by organization admins and chosen per project and item type, in order, by project admins (7.2);
- required fields per item type (7.3);
- custom fields in filters, list columns, board cards and CSV (7.4), with the parts that belong to later phases left to them (C1);
- removing a field from a project hides its values, and adding it back shows them again (7.5).

`README.md` 4 sets the storage: "Custom field values live in a typed value table, indexed for filtering."

This phase isn't marked "port". The Knowledge Hub has no custom fields (no matches in its `src/`), so nothing is copied.

## Starting state, checked 2026-12-03

- `main` at `ed62323`, which holds your status update to `docs/Phase-9-Completion-Report.md`. Phase 9 accepted, CI passed. Working tree clean.
- Migrations `0000` to `0016`. Seed data comes in custom migrations next to generated ones.
- Item fields are columns on `work_items`. The item screen saves one field at a time with the value it last showed (`updateItemField`, 2.9). `EDITABLE_FIELDS` and `HISTORY_FIELDS` in `item-rules.ts` list them, and a check constraint holds the history list.
- Items are created in two places: the create form (`src/app/items/actions.ts`) and the backlog's inline create (`sprint-actions.ts`).
- Item types are per organization (`item_types`), turned on per project (`project_item_types`), and managed on `/admin/item-types` with the organization permission `item-types.manage`. Project settings tabs: Details and access, Item types, Board, Restricted items, Requests.
- The list view (`/projects/KEY/items`) has fixed columns and sorts by one column. Chosen columns (8.5) and the filter language (8.1) are Phase 14. CSV export (17.1) and import (17.2) are Phase 19.
- Board settings exist (Phase 7). Card layout settings are an area 4 Later item.
- Transition rules can require `assignee`, `dueDate`, `labels` and `description` (`REQUIRABLE_FIELDS`, 3.5).
- Live updates: item events `created`, `updated`, `restricted`; project events `workflow`, `board`, `sprint`.
- No time zone handling anywhere yet. Dates are calendar days.
- `docs/accepted-risks.md`: ADMIN-001, ITEMS-001, DEV-001. No review trigger applies. Custom fields show no item keys, and their values are read only through item reads that are already access-checked.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 7.4 says custom fields work in filters, list columns, board cards and CSV. The filter language and chosen list columns are Phase 14 (8.1, 8.5), and CSV is Phase 19 (17.1, 17.2). Board cards need a choice of which fields show, but card layout settings are an area 4 Later item. | **Phase 10 builds the typed, indexed value table and board cards. Filters and list columns come with Phase 14, and CSV with Phase 19, each built over this table. On board cards, a project admin picks up to 3 custom fields in board settings (D16). That is all; the rest of card layout stays Later.** | Building filters or CSV now would mean building Phase 14 or 19 early, which `CLAUDE.md` forbids. Without a choice of fields, cards could show none (breaking 7.4) or all (unreadable). Three chosen fields is the smallest thing that keeps 7.4. |
| C2 | 16.2 (organization admins manage global lists, custom fields among them) is listed under Phase 20, but 7.2 needs organization admins to create fields now. | **Phase 10 builds the organization's custom field screen, as Phase 5 built item types early. Phase 20 keeps priorities, resolutions and link types.** | 7.2 can't be built without it. Item types set the precedent. |

## Decisions for the owner

### Defining fields

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Who manages field definitions? | **A new organization permission `fields.manage`, held by organization admins, on a new admin page `/admin/fields` (under "Custom fields" in the admin sidebar).** | 7.2. Its own permission, like `item-types.manage`, so code never checks the role. |
| D2 | What does a field have? | **A name (1 to 40 characters, unique in the organization without regard to case), a type from 7.1, and optional help text (up to 200 characters, plain, shown under the field). The type can't change after creation. Names and help text can change.** | Changing a type would mean converting or dropping stored values. A new field is the honest way to change type. |
| D3 | Options for single and multiple choice? | **Up to 100 options per field, each 1 to 60 characters, unique per field without regard to case. Admins add, rename and reorder them, and retire one instead of deleting it. A retired option stays on items that have it, shown as "(retired)", and can't be chosen again. Retired options can be restored.** | Deleting an option would silently change items. Retiring keeps history and values readable. |
| D4 | Removing a field from the organization? | **Retire it: it leaves every project, screen, board card and requirement. Its values and history stay. A retired field can be restored, and projects that used it get it back in the same places. No permanent delete in v1.** | Same reason as D3, and the same shape as 7.5 one level up. |
| D5 | Limits? | **At most 200 fields per organization, retired ones counted. At most 50 fields per project and item type. At most 3 on board cards (D16).** | Keeps the item screen and every read bounded. 200 is far above what 100 people need. |

### Values

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D6 | How are values stored (`README.md` 4)? | **One table `work_item_field_values`: item, field, and one typed column per kind of value (`text_value`, `number_value`, `date_value`, `instant_value`, `option_id`, `user_id`, `boolean_value`, `rich_value`). A check says exactly one is set and that it matches the field's kind. Multiple choice and people use one row per value. Indexes on each typed column with the field, for Phase 14's filters.** | The typed table the README names. Typed columns keep sorting and comparing correct (numbers as numbers, dates as dates) and let Phase 14 compile filters to plain indexed SQL. |
| D7 | What each type accepts? | **Short text: one line, up to 255 characters. Long text: the rich editor's schema, the same tools and size limit as descriptions, no raw HTML. Number: up to 12 digits before the point and 4 after, negative allowed. Date: a calendar day. Date and time: an instant, stored as `TIMESTAMPTZ` and shown in the reader's browser time zone. Single choice: one active option. Multiple choice: up to 50 active options. Person: one person. People: up to 20 people. Checkbox: on or off. Address: an `http` or `https` URL up to 2,000 characters, shown as a plain link that opens in a new tab with `rel="noopener noreferrer nofollow"`.** | Every value is validated on the server against its type, as `CLAUDE.md` asks. The URL rule matches 18.1's plain links. |
| D8 | Who may be chosen in person and people fields? | **Active people who can view the item (for a new item, who can browse the project, checked again once the item's restriction is saved, as the assignee is). A person who later loses access or is deactivated stays in the value, shown by name, with "(deactivated)" when they are.** | Naming someone who can't see the item would point them at work they can't open. Removing them silently later would change items without a history row. |
| D9 | Who edits values? | **`items.edit` on the item, for every type, people fields included. Saved one field at a time with the value last shown, so a change made elsewhere comes back as a conflict with the current value (2.9). A new command `setItemFieldValue`, beside `updateItemField`.** | 12.2 has no separate permission. `items.assign` is about the assignee only. One field at a time matches the rest of the item screen. |
| D10 | History? | **A new history field `custom-field`. Its from and to values hold the field ID and the value as stored (option and person IDs, never names). The history view shows the field's current name, option names and people names. Rows stay in history after a field is removed from the project or retired.** | 9.3 keeps every change. IDs keep renamed options and fields reading correctly, as Phase 9 did for links. History is a record, so hiding a field from screens (7.5) doesn't rewrite it. |
| D11 | Hidden values (7.5)? | **Every read returns a value only when the field is active for the item's project and type right now. Removing a field, retiring it, or changing an item's type to one without the field hides the value; nothing is deleted. Putting the field back shows it again.** | 7.5, applied the same way whatever the reason the field left. |

### Projects and required fields

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D12 | Where do project admins choose fields? | **A new project settings tab "Fields", with `project.administer`. Choose an item type, then add fields from the organization's list, remove them, reorder them (drag, with Move up and Move down for keyboards and phones), and mark each required. "Copy from another type" fills a type from one already set up. New projects start with no custom fields.** | 7.2 and 7.3 say per item type. Copying saves setting up four types by hand. Templates don't set fields, because fields are the organization's own. |
| D13 | What project admins see of the organization's fields? | **Every active field's name, type and help text, so they can choose. Not which other projects use it.** | They need the list to choose from. Field definitions hold no item data. |
| D14 | When does "required" apply (7.3)? | **When creating an item of that type, and when saving: a required value can't be cleared. Items that existed before the field became required, and items whose type changed, keep working and show "Required" beside the empty field until someone fills it. A checkbox can't be required. Transitions don't check custom fields.** | Refusing every edit on old items until someone fills a new field would stall a team the moment an admin marks it required. A checkbox is never empty. 3.5's transition rules name standard fields only. |
| D15 | Required fields and the backlog's inline create? | **If the chosen type has required fields, inline create says so and offers "Open the full form", with the summary carried over.** | Inline create has one line, no room for fields. |

### Screens

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D16 | Board cards (C1)? | **In board settings, a project admin chooses up to 3 custom fields to show on cards, in order. A card shows a chosen field only when it is active for the card's type and has a value, compactly: text cut to one line, choices as small tags, people as initials with the name for screen readers, checkbox as "Yes" only.** | 7.4 within C1. |
| D17 | Item screen and create form? | **A "Fields" section in the item screen's details, in the project's order for the item's type, each field editable in place like the standard ones. The create form shows the type's fields under the standard ones, required ones marked, and redraws when the type changes.** | 7.2's order and 7.3's markers in the places people already edit items. |
| D18 | Admin screen? | **`/admin/fields`: list (name, type, how many projects use it, retired or not), create, rename, help text, options, retire and restore.** | D1 to D4. The count is a number only, as the item types page shows. |

### Live updates, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D19 | Live updates? | **A value change sends the item's `updated` event, as any field edit does. A change to a project's field setup or card fields sends a new project event `fields`, so open item screens, create forms and boards refetch. Retiring or restoring a field, or changing its options, sends `fields` to every project using it, after commit. Events carry IDs only.** | Same rules as every other event. Without the project event, an open screen would keep showing a removed field. |
| D20 | Audit? | **New audit events: `fields.created`, `fields.changed`, `fields.options-changed`, `fields.retired`, `fields.restored`, and `projects.fields-changed` (IDs of the type and fields added, removed or made required). Details hold IDs and the field type only, never names, help text or values.** | Configuration changes are audited like item types. Values are item edits, kept in history (as in Phase 9 D22). |
| D21 | Migration? | **One generated migration: `custom_fields`, `custom_field_options`, `project_item_type_fields`, `board_card_fields`, `work_item_field_values` with their checks and indexes, and `custom-field` in the history field check. No seed data, so no custom migration unless review finds a rule Drizzle can't express. The organization seed grants nothing new; `fields.manage` comes with the admin role in code.** Tested over Phase 9 data. | Nothing to backfill: no field exists before this phase. |
| D22 | New packages? | **None.** | Drag and drop uses `@dnd-kit/core`; the rich editor is already in place. |

## What is ported from the Knowledge Hub

Nothing. It has no custom fields.

## Tables

| Table | Purpose |
|---|---|
| `custom_fields` | Organization, name, type, help text, retired at, version, created at |
| `custom_field_options` | Field, name, position, retired at |
| `project_item_type_fields` | Project, item type, field, position, required (unique per project, type and field) |
| `board_card_fields` | Board, field, position (at most 3, checked in the command) |
| `work_item_field_values` | Organization, item, field, and one of `text_value`, `number_value`, `date_value`, `instant_value`, `option_id`, `user_id`, `boolean_value`, `rich_value` |

Also: `custom-field` in the history field check. Rules across rows (option belongs to its field, value kind matches the field type, limits) are checked in commands and tested.

## Rules

- Values are read only through item, board and create-form reads that already pass `itemAccess`. No new read returns values for an item the reader can't view.
- A value is shown only while its field is active for the item's project and type (D11).
- Every value is validated on the server against its field's type. Long text is schema-validated rich text, never HTML.
- Audit, outbox, job results and logs hold IDs only, never field names, help text or values.
- Live events carry IDs only, are sent after commit and rechecked per reader.

## In scope

1. Field definitions, options, retiring and the admin page (C2, D1 to D5, D18).
2. The value table and validation for every type (D6 to D8).
3. Editing values on the item screen and create form, with conflicts and history (D9, D10, D17).
4. The project "Fields" settings tab, order and required fields (D12 to D15).
5. Board card fields (C1, D16).
6. Hiding and showing values (D11).
7. Live updates, audit and the migration (D19 to D21).

## Out of scope

Custom fields in the filter language, filter builder and list columns (Phase 14); CSV (Phase 19); moving items with their fields (Phase 18); custom fields in transition rules; default values; calculated fields and cascading selects (area 7 Later); notices about field changes (Phase 13); other card layout settings (area 4 Later); mentions in long text fields notifying anyone (Phase 13); images in long text (Phase 11).

## Tests

- **Unit:** value validation for every type (lengths, one line, numbers and decimals, real days, instants with offsets, URLs and schemes, list sizes); which fields are active for a project and type; required checks on create and clear; comparing shown and current values per type (sets for multiple choice and people); card value formatting.
- **Integration:**
  - definitions: create, rename, help text, the name rule, the 200 cap, options (add, rename, reorder, retire, restore), retire and restore a field; refused without `fields.manage`; audit details hold no names;
  - project setup: add, remove, reorder, required, copy from another type, the 50 cap, refused without `project.administer`;
  - values: every type saved, changed and cleared through `setItemFieldValue`, with history, version bump and stale-value conflicts; invalid values refused; retired options refused as new values and kept as old ones; person fields refuse people who can't view the item, including on a restricted item;
  - required: create refused without them, clearing refused, old items and type changes still edit;
  - hiding: removed, retired and type-changed fields hide values; adding back shows them unchanged;
  - board: card fields shown only for active fields and only on cards the reader can view;
  - live hub: value changes reach only readers of the item; `fields` reaches the projects using a changed field;
  - upgrade over Phase 9 data: tables created, items and history unchanged, the new checks hold.
- **Permission matrix:** every new read (admin field list, project field setup, field choices for a project, the person picker for a field) and command (definitions, options, project setup, card fields, `setItemFieldValue`) for every existing actor, with hidden and missing items compared exactly for `setItemFieldValue` and the person picker.
- **Browser:** an organization admin creates a single choice field with options and a people field; a project admin adds them to Bugs in order, marks one required, and puts one on board cards; a member is refused creating a Bug without it, then creates one; a second browser on the item sees the value change live; the board card shows it; removing the field from the project hides it on open screens, and adding it back shows the old value; an organization admin with no project access still can't open the project's items; axe on the new screens in both modes and at 320 px.

## Validation checklist

- [x] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [x] Unit and integration tests, in PowerShell, as the runtime role
- [x] Browser tests with `next dev` and against the production build
- [x] `db:generate` reports no changes; the migration reviewed and applied over Phase 9 data
- [x] Every operation is in the permission matrix and every screen states its access
- [x] No field names, help text, values or item text in audit, outbox, job results or logs
- [x] No raw colors; new tokens (if any) pass the contrast test
- [x] No new packages
- [x] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 10? |
|---|---|
| The permission matrix doesn't catch a missing visibility filter on epic children, because its project has no epics (Phase 9 remaining issue) | Yes, approved 2026-12-03 |
| `next dev` browser runs: the stale `.next/dev` sign-in loop and a slow backlog live check (Phase 9) | No; I'll report dev runs as they come out |
| A single spec against a cold `next dev` can time out in `beforeAll` | No |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-10-Completion-Report.md`, with the same sections as before.
