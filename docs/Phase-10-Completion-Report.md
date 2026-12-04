# Phase 10 Completion Report

**Status: implemented, awaiting owner review. Not committed; CI not run.**

## Summary

Organizations can now define custom fields. Projects choose which fields each item type uses.

- **Eleven field types (7.1):** short text, long text, number, date, date and time, single choice, multiple choice, person, people, checkbox and address (URL). The server checks every value against its type (D7).
- **Defining fields (7.2, C2, D1 to D5, D18).** Organization admins manage fields on `/admin/fields`, through the new permission `fields.manage`. They can:
  - create a field with a name, a type and optional help text;
  - rename it or change its help text (its type never changes);
  - add, rename, reorder, retire and restore options;
  - retire and restore the field itself.

  Nothing is ever deleted. Limits: 200 fields per organization (retired ones counted), 100 options per field, 50 fields per item type, 3 fields on board cards.
- **Per project and type (7.2, 7.3, D12, D13).** A new "Fields" tab in project settings, for people who administer the project. For each item type, they can:
  - add and remove fields;
  - reorder them by drag or with Move up and Move down;
  - mark fields required;
  - copy another type's setup.
- **Item screen and create form (D9, D17).** Fields appear in the item's details, in the project's order. Checkboxes and single choices save as soon as they change; the other types use Edit, Save and Cancel. Each save sends the value the screen showed, so a change made elsewhere comes back as a conflict (2.9). The create form shows the chosen type's fields, with required ones marked.
- **Required fields (7.3, D14, D15).** A required field must be filled when an item is created, and can't be cleared later. Items made before the field became required, and items whose type changed, still edit normally. They show "Required" beside the empty field. The backlog's one-line create offers "Open the full form" for a type with required fields, carrying the summary across.
- **Board cards (7.4, C1, D16).** In board settings, a project admin chooses up to 3 fields to show on cards. A card shows a chosen field only when the field is active for the card's type and has a value.
- **Hiding values (7.5, D4, D11).** A value shows only while its field is active for the item's project and type. Removing a field from a type, retiring it, or changing an item's type hides the value without deleting it. Putting the field back shows the old value. A retired field keeps its place, so restoring it puts it back where it was.
- **History (D10).** Each value change writes a `custom-field` history row holding only the field ID and the stored value (option and person IDs). The history view shows current names.
- **Live updates (D19).** A value change sends the item's own `updated` event. Changes to a project's setup or card fields, and changes to a field definition, send a new project event, `fields`, to every project using the field. Open item screens, boards and create forms then read again.

C1, C2 and D1 to D22 were built as approved on 2026-12-03. The approved carry-over is done too: the permission matrix project now has an epic with an open child and a restricted child. Details decided while building are listed under Architectural decisions.

Nothing was ported. The Knowledge Hub has no custom fields.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. No new packages (D22).

## Policies

- **Visibility (README 6).**
  - Values are read only inside reads that have already checked the item: the item screen, the board, the create form and history.
  - The person picker for a field lists only active people who can view the item. For a new item, it lists those who can browse the project.
  - A hidden item and a missing one give the same response for `setItemFieldValue` and `findFieldPeople`. The matrix checks this exactly.
- **Permissions.**
  - Field definitions need `fields.manage`.
  - A project's field setup and its card fields need `project.administer`.
  - Saving a value needs `items.edit` on the item.
  - The person picker needs `items.edit` on the item, or `items.create` on the project for a new item.
  - Organization admins get no access to any project through these permissions.
- **People (D8).** A person or people value may name only active people who can view the item. The check runs again once a new item's restriction is saved. A person already in a value stays, and is shown with "(deactivated)" when they are.
- **Content.**
  - Long text is validated as rich text, never raw HTML.
  - Addresses must be `http` or `https`. They open in a new tab with `rel="noopener noreferrer nofollow"`.
  - Every value is checked on the server, whatever the browser sent.
- **Transactions and locks.** Each command runs in one transaction.
  - A value save locks the item.
  - Creating a field locks the organization row, so two creations at once can't pass the 200 cap.
  - Saving options locks the field.
  - Saving project setup locks the project.
  - Saving card fields locks the board.
- **Audit (D20).** The new events are `fields.created`, `fields.changed`, `fields.options-changed`, `fields.retired`, `fields.restored`, `projects.fields-changed` and `boards.card-fields-changed`. Details hold IDs and the field type only.
- **Live updates.** Events carry IDs only. They are sent after commit and checked per reader before delivery.

## Architectural decisions

As approved in `docs/Phase-10-Custom-Fields-Implementation-Plan.md`. Details decided while building:

- **Board card fields have their own audit event, `boards.card-fields-changed`.** D20 doesn't name one. Without it, the change would go unaudited.
- **Setups and card fields are checked against the list the screen showed, not a version number.** Bumping the project or board version would have made the open project details form and board settings editor report conflicts that weren't real.
- **A field that isn't active on the item's type is refused as invalid** (`validation_failed`), not as not found. The item itself is visible, so nothing is revealed.
- **A checkbox is stored as a row when on and no row when off.** "Off" and "never set" are the same, so a checkbox is never empty and can't be required.
- **Values set when an item is created write no history rows of their own.** The `created` row covers them, as it does for the standard fields.
- **"Copy from another type" fills the editor in the browser.** Nothing is saved until "Save fields for X", which goes through the same checks as any other setup.
- **Date-and-time values first render in UTC on the server, then in the reader's time zone once the page loads** (`LocalTime`). The server doesn't know the reader's time zone.
- **New positions skip the places of retired fields.** Without this, a setup saved while a field was retired could take its place, and restoring the field put it in the wrong order. The integration tests found this; it is fixed and tested.
- **`createField` checks the type itself.** Before, an unknown type reached the database and failed on its check constraint instead of being refused as invalid. The integration tests found this; it is fixed and tested.
- **"Open the full form" from the backlog carries the summary and type, but not the sprint.** The full create form has no sprint field. The item lands in the backlog and can be planned from there.

## Migrations

| Migration | Contents |
|---|---|
| `0017_custom_fields` | The five tables of D21 (`custom_fields`, `custom_field_options`, `project_item_type_fields`, `board_card_fields`, `work_item_field_values`) and `custom-field` in the history field check. Field names are unique per organization and option names unique per field, without regard to case. `work_item_field_values` has a `field_type` column with a composite foreign key to `custom_fields (id, type)`, so a value's type is always its field's. A composite foreign key to `custom_field_options (field_id, id)` means an option always belongs to its field. A check says exactly one value column is set, and that it is the right one for the type. Partial unique indexes allow one value for single-value types, and one row per option or person for multiple choice and people. Each value column is indexed with the field for Phase 14's filters. Generated, no custom SQL. |

Reviewed and applied to the development database with `npm run db:migrate`. `phase-10-upgrade.test.ts` applies it over Phase 9 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed. It reports 4 moderate findings in the `esbuild` chain of development tools, which DEV-001 already covers |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; `/admin/fields` and `/projects/[key]/settings/fields` are listed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm run test:unit` | 485 passed (27 files) |
| `npm run test:integration` | 2,418 passed (28 files) |
| `npm run test:e2e` with `CI=1` against the production build | 63 passed, none flaky. `custom-fields.spec.ts` also passed 6 of 6 in two separate runs before that |
| `npm run test:e2e` against `next dev` | **Not clean.** Full run, after deleting `.next/dev`: 58 passed, 2 failed, 3 didn't run. (1) `accounts.spec.ts`'s two-step test found no recovery codes; it passed in a rerun of that spec on `next dev` and in the production run, and Phase 10 didn't touch two-step. (2) `custom-fields.spec.ts`'s check that a removed field disappears from another browser's open item screen within 2 seconds. A rerun of the two specs first hit the stale `.next/dev` sign-in loop; after deleting `.next/dev` again, `accounts.spec.ts` passed in full and the custom-fields check failed again, this time on the field coming back. With the limit raised to 15 seconds for one measuring run (then restored byte for byte), the removal arrived after 1,931 ms and all 6 tests passed. So the event arrives, but `next dev` re-renders the item page at the edge of 2 seconds. Against the production build the same checks passed in all three runs |
| `db:generate` | No changes; the migration reviewed |
| Permission matrix | `item-matrix.test.ts` has 1,424 tests, up from 1,192. It now covers every exported operation of the three fields modules, for every kind of actor. Organization-only operations allow only the organization admin. Project setup and card fields allow only project administrators. Value saves and the person picker allow only members, and the same two operations are checked on a restricted item. The exact hidden-versus-missing comparison includes `setItemFieldValue`, `findFieldPeople`, and reading an epic's restricted child. The coverage test lists the ten helpers that have no actor (they run inside reads and commands that have already checked access) |
| Epic children in the matrix (approved carry-over) | The matrix project now has an epic with an open child and a restricted child. A new check compares, for every reader, the epic's children, total, progress and timeline rows, the timeline's one-row read, and the item list. The list-versus-backlog checks now allow for the epic, which the backlog leaves out |
| Rules broken on purpose | Removing the visibility filter from `epicChildren` in `hierarchy.ts` failed 5 matrix tests: the new check, for each reader outside the restriction. In Phase 9 the same change failed no matrix test. I restored the file from a copy and compared the two byte for byte |
| Names in audit, outbox, jobs and logs | After the production-build browser run: 102 audit rows (6 of them field events), 0 outbox rows, 1 job row and 2 `custom-field` history rows. None held a field name, option name, help text, value or summary the tests typed. The integration tests also check that audit details hold IDs only. The new code writes no logs |
| Theme tokens | No new tokens or raw colors; the raw-color unit test passes. New screens use the shared components (`Notice`, `Badge`, `Select`, `List`, `Section`, `ActionForm`) |
| Atlassian names, icons, colors or copy | None in `src/`. The admin icon is Lucide's `ListPlus` |
| Rules in `CLAUDE.md` | No `process.env`, Drizzle or `@/db` imports in `src/app` pages or `src/components`. Server actions only pass the database to modules, as the existing action files do |
| Secrets | None in the changed and new files. The browser spec uses the shared test password, as every spec does |
| CI | **First run failed** one integration test: a board card showed a multiple-choice value as "Beta, Alpha" instead of "Alpha, Beta". Values are read in ID order, and IDs are random, so the order passed or failed by chance. Fixed in `cardFieldValues`: cards now list options in the field's option order and people by name. Typecheck and lint pass, `custom-fields.test.ts` passes 19 of 19, and the card test then passed in 5 repeat runs. The next CI run failed one browser test from Phase 8, `backlog.spec.ts` "completing the sprint": the admin saw 0 items done instead of 1. The board moves a card on screen before the server saves the move. The test waited only for the card to appear in Done, then opened the board as the admin, sometimes before the move was saved. The test now also waits for the board's "moved to Done" message, as `boards.spec.ts` already does. No product code changed for this. `backlog.spec.ts` passed 5 of 5 against a fresh production build. CI needs to run again after the owner pushes the fixes |

## Tests executed

- **Unit (`field-rules.test.ts`, 13, new):**
  - names, option names and help text;
  - each type's validation: one-line text, rich text without raw HTML, number precision and canonical form, real calendar days, instants needing a time zone and stored in UTC, choice and people IDs with their limits, checkboxes, `http`/`https` addresses only;
  - comparing the shown and current values (lists as sets, a checkbox's off as empty, instants as moments, numbers by value);
  - missing required fields;
  - a type's setup (duplicates, too many, unknown or retired fields, a required checkbox);
  - card text.
- **Integration (`custom-fields.test.ts`, 19 tests, new):**
  - **Definitions:** only `fields.manage`; the name rules, case-insensitive uniqueness, help text, options on non-choice types, unknown types; renaming with a version check; audit with IDs only.
  - **Options:** a swap of two names, retiring, adding, leaving one out, listing one twice, another field's option, stale versions; options never deleted.
  - **The 200 cap:** made of filler rows, then removed.
  - **Project setup:** refused for members and viewers. Organization admins and strangers get "not found". Order and required flags are saved. Refused: stale setups, required checkboxes, duplicates, unknown fields, types the project doesn't use. Copying from another type works, the audit details are checked, and the 50-per-type cap holds.
  - **Values:** every type saved, read back and cleared, with history shown by name but stored as IDs. Invalid values are refused, including raw HTML, `javascript:` addresses and another field's option. A stale save gets a conflict with the current value. A viewer gets "forbidden", and a hidden item answers like a missing one.
  - **Retired options:** an item keeps a retired option, which isn't offered or accepted anywhere else.
  - **People:** a person or people field refuses someone outside a restriction, a stranger and a deactivated person. The picker agrees.
  - **Required fields:** a new item can't skip a required field or include unknown or invalid fields. A required value can't be cleared. Older items and type changes still edit, and a value bumps the item's version. A retired required field stops being required.
  - **Hiding (7.5):** removing a field from a type, retiring it and changing an item's type hide the value. Putting the field back shows it unchanged, in its old place.
  - **Board cards:** up to 3, from fields the project uses, with conflicts and refusals. Cards show values only for types that use the field. A retired field leaves the cards and comes back in its place.
- **Live hub (1 new test):** a value change reaches only readers who can view the item. Setup, rename and card-field changes send `project.refresh` to the project, and nothing to other projects. No value appears in any message.
- **Upgrade (`phase-10-upgrade.test.ts`, new):** Phase 9 migrations and data, then Phase 10.
  - Items, links and history are unchanged, and the new tables are empty.
  - The database refuses a value whose type isn't its field's, a value in the wrong column, a second value for a single-value field, another field's option, a repeated option, duplicate names and bad positions.
  - History accepts `custom-field` rows.
- **Matrix:** as in Validation results. The seed test's table list includes the five new tables.
- **Browser (`custom-fields.spec.ts`, 6 tests):**
  - **Definitions:** an organization admin creates a single choice field with options and a people field, with help text; axe passes.
  - **Project setup:** the project admin adds both to Bug, reorders them, makes Area required, saves, and chooses Area for board cards; axe passes.
  - **Required on create:** a member is refused a Bug without Area, then creates one.
  - **Live values:** a second browser on the item sees Area change and a reviewer added, live. The help text shows, axe passes, and the board card shows "Area: Checkout".
  - **Hiding:** removing Area from Bug hides it on the second browser's open item screen, live. Adding it back shows "Checkout" again.
  - **No automatic access:** the organization admin gets 404 for another SBU's project items and field setup. A member gets 404 for this project's field setup and sees no field admin screen.
- **Accessibility:** `look-and-feel.spec.ts` includes `/admin/fields` and `/projects/[key]/settings/fields` in its every-screen axe check in both modes and in its 320 px list. `accounts.spec.ts` lists the admin page as admin-only and the project page as needing sign-in.

## Not tested

- In a browser:
  - every field type (one browser test covers single choice and people; the other types are covered by integration and unit tests);
  - dragging fields in the project setup (Move up is tested; drag and the move buttons call the same reorder);
  - the options editor, "Copy from another type", retiring a field on the admin screen, and the backlog's "Open the full form" link.
- The date-and-time field in a non-UTC browser time zone.
- Two administrators saving the same type's setup at once. The shown-list conflict is tested in integration.

## Remaining issues

- **`next dev` live timing.** The custom-fields spec's live checks for removing and restoring a field fail on `next dev` about half the time: measured at 1,931 ms against a 2-second limit. They passed every time against the production build. Item and project events share one channel and one delivery path, so this is the dev server re-rendering the item page, as with Phase 9's backlog check. If you want dev runs clean, I could give the field-setup checks a longer limit than other live checks; I haven't, because it would loosen the 2-second rule from the Phase 5 tests.
- **One `next dev` failure in `accounts.spec.ts`** (no recovery codes shown during two-step setup), which didn't repeat in a rerun on `next dev` or against the production build.
- **The backlog's "Open the full form" doesn't carry the sprint** (see Architectural decisions).
- Carried over: the stale `.next/dev` sign-in loop (it appeared twice this phase and was cleared each time by deleting `.next/dev`), and a single spec against a cold `next dev` timing out in `beforeAll`.

## Files

**New:**
- **Rules and schema:** `src/modules/fields/field-rules.ts`, `src/db/schema/fields.ts`.
- **Modules:** `src/modules/fields/fields.ts`, `field-values.ts`, `project-fields.ts`.
- **App:** `src/app/items/field-actions.ts`, `src/app/admin/fields/page.tsx`, `src/app/projects/[key]/settings/fields/page.tsx`.
- **Components:** `custom-fields.tsx`, `field-options-editor.tsx`, `project-fields-editor.tsx`, `local-time.tsx`.
- **Migration:** `0017_custom_fields.sql` and its snapshot.
- **Tests:** `field-rules.test.ts`, `tests/integration/fields/custom-fields.test.ts`, `phase-10-upgrade.test.ts`, `tests/e2e/custom-fields.spec.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Rules and schema:** item rules (history field), organization permissions, live events, audit event definitions, schema index.
- **Modules:** work items (create, item read, create options, history), boards (card fields), sprints (`hasRequired` for inline create).
- **App and components:** item actions, page data, the item screen, the create form and page, board settings, the board and backlog views, item fields and history, the person picker, settings tabs, the navigation and admin sidebar.
- **Tests:** the matrix, live-hub, seed and look-and-feel tests, `accounts.spec.ts`, and `tests/helpers/item-accounts.ts` (an optional `org-admin` flag).

`git status` lists them all.
