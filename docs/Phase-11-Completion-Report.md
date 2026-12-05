# Phase 11 Completion Report

**Status: implemented, awaiting owner review. The first CI run failed on a backlog test's timing (see CI below); the fix is not yet pushed.**

## Summary

Work items can now hold files, and descriptions and long text fields can hold images.

- **Storage (D1 to D5).** One `FileStorageService` with a disk adapter and an S3 adapter, chosen by `FILE_STORAGE`. Files are stored under random keys; names live only in the database. The disk adapter writes to a temporary name and renames, so a crash leaves no half file. `FILE_DIRECTORY` is refused inside `public/`, `.next/` or the source. Both adapters pass one shared set of tests, the S3 one against the Versity gateway (`test-s3` in Compose, `127.0.0.1:7072`, and in CI).
- **Uploads (D6 to D11).**
  - One file per request to `POST /api/items/[itemId]/attachments`, or `POST /api/projects/[projectId]/attachments` for the create form.
  - Sign-in, the request's origin and `items.attach` are checked before the body is read. The body is streamed to storage and never held in memory.
  - The size is counted while streaming, against the organization's limit (100 MB by default, 1 to 500 MB in organization settings).
  - The kind of file comes from its first bytes, never its name.
  - With `CLAMAV_HOST` set, each file is scanned before it is attached; infected files are refused and audited, and an unreachable scanner refuses the upload. Organization settings say whether scanning is on.
  - Limits: 200 attachments per item, 5 uploads at once per person, 100 images per text.
- **Attachments (D12 to D16).**
  - An "Attachments" section on the item screen. Everyone who can view the item can open, preview and download its files.
  - People with "attach files" can choose files or drop them on the section. Progress shows only to the uploader; the file appears for everyone once it arrives.
  - The uploader can remove their own while they hold "attach files"; anyone with "delete items" can remove any. Removal asks first, and warns when the item's text shows the file.
  - History records each add and remove by name, with "(removed)" once removed. The item's version goes up, and the item's live event is sent after commit.
- **Images in text (D17, D18, D22, D23).**
  - Rich text schema version 2 adds an image block (attachment, alt text, width of 25, 50, 75 or 100 %). Version 1 still reads.
  - Images can be pasted, dropped or chosen with the toolbar's Image button. They upload as attachments of the item, and the editor asks for alt text.
  - An image may show only its own item's attachment. One pasted from another item the person can view is copied (a new attachment sharing the same stored bytes). Anything else is left out, and the person is told how many.
  - On the create form, chosen files and pasted images are uploaded as pending, seen only by their uploader, and attached when the item is created. Pending uploads older than a day are removed by the hourly cleanup.
  - An image whose attachment was removed shows "This image was removed, or you can no longer see it."
- **Previews and downloads (D19 to D21).**
  - Images, MP4 and WebM video, and MP3, Ogg and WAV audio preview in the page. A PDF is drawn to a canvas by `pdfjs-dist`, loaded only when the preview opens. Text shows its first 1 MB as plain text. Everything else only downloads.
  - `GET /api/attachments/[attachmentId]` checks access on every request and supports byte ranges. Missing, hidden, removed and someone else's pending attachments all get the same 404.
  - Headers: `nosniff`, a content policy allowing nothing (`default-src 'none'; sandbox`), same-origin, `attachment` unless the kind is on the preview list, and `private, no-cache`.

C1, C2 and D1 to D27 were built as approved on 2026-12-03. ADMIN-001 now covers attachments and images (C2). Details decided while building are listed under Architectural decisions.

## Ported from the Knowledge Hub

| Knowledge Hub | Here | Changes |
|---|---|---|
| `src/infrastructure/files/file-storage.ts`, `disk-storage.ts`, `s3-storage.ts`, `long-uploads.ts` | Same paths | Comments only |
| `src/infrastructure/scanning/clamav.ts` | Same path | Settings from `getScannerSettings` |
| `src/modules/files/detect-kind.ts`, `downloads.ts` | `src/modules/files/` | Downloads open attachments, not page files |
| `src/modules/files/uploads.ts`, `stored-files.ts` | `attachments.ts`, `stored-objects.ts` | Items instead of pages, no versions, pending uploads per uploader, images copied between items |
| `src/modules/files/file-rules.ts` and its tests | Same path | No per-page name uniqueness; generated names for pasted images; attachment addresses |
| File preview and PDF view | `src/components/files/` | Rebuilt on Phase 3's shared components and tokens |
| `FILE_*`, `S3_*`, `CLAMAV_*`, `TEST_S3_ENDPOINT` settings | `src/config/env.ts`, `runtime.ts` | Test gateway on port 7072 |
| `tests/integration/files/storage.test.ts`, `tests/helpers/files.ts`, `sample-files.ts` | Same paths | Retested here |

Left out, as planned: file versions, drafts, page file lists, space trash, video and file blocks in content, profile photos and the file list macro.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1, Versity S3 Gateway v1.11.0, ClamAV `clamav/clamav:stable` for the manual scanner check. New packages: `@aws-sdk/client-s3` and `@aws-sdk/lib-storage` 3.1184.0, `pdfjs-dist` 6.5.438, `file-type` 22.3.0 and `image-size` 2.3.0 (D27).

## Policies

- **Visibility (README 6).**
  - An attachment's rights come only from its item, through `requireItemPermission` and `holdsOnItem`.
  - The item screen lists attachments only inside `getItem`, after the item is checked.
  - Downloads are checked on every request, so losing access takes effect at once.
  - A pending attachment is visible only to its uploader.
  - Hidden and missing items and attachments give the same answer. The matrix compares them exactly.
- **Permissions.** Upload needs `items.attach` on the item, or `items.create` and `items.attach` on the project for the create form. Removal needs `items.attach` and being the uploader, or `items.delete`. The upload limit needs `organization.manage-settings`. Organization admins get no access to project files.
- **Content.** Nothing uploaded is served as a page: only the listed image, video and audio kinds are sent as themselves, and every answer carries `nosniff` and a sandboxing content policy. Images in text point only at attachment IDs, never at addresses, and the server checks each one on save.
- **Transactions.** Bytes are written and scanned outside any transaction. A stored object row is written first, then the bytes, then one transaction attaches the file, writes history and bumps the version. Removal lets go of the bytes through the outbox (`files.object-released`, carrying only the random key), after commit, once no attachment uses them.
- **Audit (D25).** `files.infected-refused` (item and project IDs; the uploader is the audit row's actor) and `organization.upload-limit-changed` (old and new size). Adding and removing are in history.
- **Live updates.** Adding and removing send the item's `updated` event, with IDs only, after commit, checked per reader.

## Architectural decisions

As approved in `docs/Phase-11-Files-Attachments-Implementation-Plan.md`. Details decided while building:

- **The limit is stored in megabytes, as `organizations.max_upload_megabytes`,** not `max_upload_bytes` as D26 named it. The setting is chosen in whole megabytes, and the check reads 1 to 500 directly.
- **No archived-project rule (D12).** Projects can't be archived yet, so there was nothing to refuse. Whichever phase adds archiving should refuse attachment changes there.
- **Copying an image from another item needs "attach files" on this item,** as well as viewing the other. It adds an attachment, so it follows the rule for adding one.
- **A pending upload is attached on create even if its image is also in the text.** The text's own settling attaches it first, and the create step skips IDs already on the item, so nothing is attached twice.
- **`imagesLeftOut` is left out of a save's result when it is 0.** The screen shows a message only when images were left out.
- **The editor sends plain JSON.** The browser test found that an image's attributes, once changed in the editor, reached the server as an unreadable reference, so the save was refused. `rich-text-editor.tsx` now copies the document to plain JSON before handing it on. This affects every rich text field.
- **How a removed image is noticed (D23).** On the item screen, an image whose attachment was on the item and has left it shows the note at once, without loading. Any other image is loaded, and shows the note if loading fails, including a failure before the page was ready. The browser test found the first version reused the browser's copy of a removed image and never noticed. A second version briefly called a just-pasted image "removed" after saving, until the page read the item again.
- **Browser tests store files in `.local/test-files`,** set in `testWebProcessEnv`, so they never mix with a developer's `.local/files`.
- **The item permission matrix's setup hook has a 60-second limit.** It passed Vitest's 10-second default once on a busy machine (while the production build ran).

## Migrations

| Migration | Contents |
|---|---|
| `0018_files_and_attachments` | `stored_objects`: organization, random unique key, size, kind and checksum (all three or none), width, height, scan result (`none` or `clean`), uploader. `item_attachments`: organization, item (null while pending), stored object (null once removed), name, uploader, created at, removed at and by. Checks: name length; removed at and by set together; only an attached one can be removed, and only a removed one has no stored object. Indexes for an item's attachments, an object's users and each uploader's pending uploads. `organizations.max_upload_megabytes`, default 100, checked 1 to 500. `attachment` in the history field check. Generated, no custom SQL. |

Reviewed and applied to the development database with `npm run db:migrate`. `phase-11-upgrade.test.ts` applies it over Phase 10 data in a database of its own. `db:generate` reports no changes.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed. It reports 4 moderate findings in the `esbuild` chain of development tools, which DEV-001 already covers |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed; the three new API routes are listed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Licenses of everything installed for production | MIT, Apache-2.0, ISC, BSD-2/3-Clause, 0BSD, MIT-0, Unlicense, and CC-BY-4.0 for `caniuse-lite`'s data. `sharp`'s Windows binary is Apache-2.0 and LGPL-3.0, and comes with Next.js as before. All compatible with AGPL-3.0 |
| `npm run test:unit` | 574 passed (28 files) |
| `npm run test:integration` | 2,666 passed (31 files), with disk and the S3 gateway, as the runtime role. One earlier full run failed the whole matrix file at its setup while a production build ran alongside; its setup hook now has 60 seconds (see Architectural decisions), and the next full run passed |
| ClamAV with a real scanner | Passed: `clamav/clamav:stable` in Docker on a spare port, with `CLAMAV_HOST` set for the integration run. Plain text was clean, the EICAR test file was found, and 5 MB of random bytes were clean. The container was removed afterwards |
| `npm run test:e2e` with `CI=1` against the production build | **74 passed**, none flaky. `attachments.spec.ts` passed 11 of 11 in 8 more runs. Before that, the first production run failed three older specs (boards, timeline, work items). They look for the text "Who can see this item", and my upload help said "Everyone who can see this item can open them". The help now says "Anyone with access to this item can open them". The browser runs also found the editor's plain-JSON bug and the two image-display problems under Architectural decisions, and mistakes in my own new spec (a page left elsewhere by the previous test, comparing per-request IDs, checking a lazy image before it loaded), all fixed |
| `npm run test:e2e` against `next dev` | **Not clean.** Last full run, after deleting `.next/dev` (the stale sign-in loop hit the run before it): 64 passed, 2 failed. (1) `custom-fields.spec.ts`'s check that a removed field disappears within 2 seconds, the Phase 10 issue. (2) `attachments.spec.ts`'s check that a saved image shows within 2 seconds. Measured with a longer limit for one run (then restored): 3.2 seconds on `next dev`, for both the person saving and the second browser. Against the production build it passed every time. Single-spec runs on a cold `next dev` also failed in `beforeAll`, as reported since Phase 8 |
| `db:generate` | No changes; the migration reviewed |
| Permission matrix | `item-matrix.test.ts` has 1,634 tests, up from 1,424. Every exported operation of the attachments and downloads modules is checked for every kind of actor, on the open item and on the restricted one: upload (to an item and to the create form), remove, discard, open and download (an item's attachment and someone's pending upload). The exact hidden-versus-missing comparison covers upload, open, download, remove, and someone else's pending upload for open and discard. The coverage test lists the nine helpers without an actor, which run inside reads and commands that have already checked access, or in the worker. The upload limit is part of `updateSettings`, already in the organization matrix |
| Screens and access | No new pages. The item screen and create form gained sections inside their existing access. `accounts.spec.ts`'s page list passes unchanged |
| Names in audit, outbox, jobs and logs | After the production-build browser run: 106 audit rows, 3 outbox rows, 1 job row and 8 `attachment` history rows. None held a file name, checksum or content. History holds attachment IDs; `files.object-released` holds only the random storage key. The only rows matching the test's file words were summary and description history, stored by design since Phases 5 and 9. The new code logs only a fixed message and the error's type and code |
| Theme tokens | No new tokens or raw colors; the raw-color unit test passes. The `.rich-image` styles use theme variables |
| Atlassian names, icons, colors or copy | None in `src/`. Icons are Lucide's `Paperclip`, `FileText`, `Trash2`, `X` and `Image` |
| Rules in `CLAUDE.md` | No `process.env` outside `src/config/`, and no Drizzle or `@/db` imports in `src/components`. The three routes only call modules |
| Secrets | None in the changed and new files. The S3 gateway's keys (`auralith` and `local_test_only`) are test-only, local and also in Compose and CI, as in the Knowledge Hub |
| CI | First run: 70 passed, 1 failed, 3 not run. The failure was in `backlog.spec.ts` (Phase 8), not in Phase 11 code. The test dragged a row while the previous move was still being saved. Once saved, the selection bar closed and moved the rows up mid-drag, so the drop missed. The test now waits for the "moved to" message and for the selection bar to close, and retries the drag until the row stays in the sprint. Locally: the spec passed 4 runs out of 4, and the full browser suite on the production build passed (74 of 74). Second run: integration tests had 1 failure (2,664 passed). A Phase 10 test in `live-hub.test.ts` expected two live events in the order they were sent. Each event's access is checked on its own before delivery, so they can arrive in either order. That test, and an earlier board test with the same pattern, now check which events arrive, not their order. Locally the file passes, 17 of 17. The third CI run is still pending. The workflow now starts the S3 gateway before the tests |

## Tests executed

- **Unit:**
  - `file-rules.test.ts` (new, adapted from the Knowledge Hub): file names and pasted-image names; kinds from the first bytes, including text cut mid-character and image sizes; previews per kind; ranges; download headers; size text; attachment addresses, removal rights and images found in documents; storage keys; the ClamAV client's chunks, replies and failures.
  - `content.test.ts`: schema version 2 with images, every refused image shape (addresses, other attributes, odd widths, long alt text, inline images), the 100-image limit, version 1 still reading, and the editor's schema matching the server's.
  - `env.test.ts`: the file settings, a served `FILE_DIRECTORY` refused, S3 keys both or neither.
- **Integration, `storage.test.ts` (new, ported, 13 tests):** disk and S3 pass the same tests: exact bytes in parts, ranges, empty and multi-part files, nothing stored when the body fails early or late, missing objects, refused keys. Disk leaves no temporary files; an unreachable S3 is an error, not a missing file. A real ClamAV tells clean from infected (run with `CLAMAV_HOST`, see Validation results).
- **Integration, `attachments.test.ts` (new, 24 tests):**
  - **Uploading:** the kind from the bytes (a PNG named `.txt`), image size, history, the version, `mayRemove`, a full download; pasted names; HTML only downloads; byte ranges and `304`; forbidden for viewers and not found for strangers.
  - **Limits:** the limit before and while reading, with nothing kept; 5 uploads at once (someone else not held up); 200 per item, removed ones not counted.
  - **Streaming:** 100 MB uploaded with memory growing under 40 MB.
  - **Access:** a download refused at once after the item is restricted.
  - **Live:** add and remove each reach an item reader, with the ID only.
  - **Scanning:** infected refused and audited with IDs only, for an item and for the create form; an unreachable scanner refuses; a clean scan is recorded. A fake ClamAV server checks the protocol: the command, chunk lengths, OK, FOUND, a dropped connection, and nothing listening.
  - **Removing:** own, any, forbidden and not found; history with "(removed)"; bytes released through the outbox and removed by the handler.
  - **Images:** copied from a visible item (sharing bytes, kept until both are removed); left out from a hidden item or a missing one, and counted; the same in a long text field; an item's own images unchanged.
  - **Create form:** pending uploads seen only by their uploader, attached on create (with history), another's or a used one refused, another's pending image left out of the text, discard, and the hourly cleanup of old pending uploads and unused objects.
  - **Setting:** 1 to 500, audited with the values only, used by the item screen.
- **Upgrade (`phase-11-upgrade.test.ts`, new):** Phase 10 migrations and data, then Phase 11. Items, history and the organization are unchanged; the new tables are empty; the limit is 100; and every new check refuses what it should. History accepts `attachment` rows.
- **Permission matrix:** see Validation results. The seed test's table list includes the two new tables.
- **Browser (`attachments.spec.ts`, new, 11 tests):**
  - **Create form:** two files chosen, one dropped, the other attached on create and seen by a second member; axe passes.
  - **Item screen:** a text file attached and seen live by a second browser. Its preview shows a script as text and runs nothing, and offers Download; axe passes on the preview.
  - **Previews:** an image preview loads the image; a two-page PDF is drawn page by page; axe passes.
  - **Images in text:** an image pasted into the description, given alt text and saved, shows in both browsers with its alt text.
  - **Accessibility:** the item's files in light and dark mode, and at 320 px without sideways scrolling.
  - **Removing:** removing the pasted image warns that the text shows it, and the text then says the image was removed. A member can't remove another's file; the project admin can.
  - **Create form image:** an image pasted while writing a new item is attached on create and shows to another member.
  - **Addresses:** a download sends `nosniff`, the sandboxing policy and `attachment` for text. Signed out, it isn't served; missing and malformed IDs give the same 404 body.

## Not tested

- Dragging files onto the attachments section or into the editor in a browser. Choosing and pasting go through the same upload code.
- Video and audio previews in a browser. Their headers and ranges are tested in integration.
- Hostile SVG and disguised files in a browser. Integration and unit tests check that they get `application/octet-stream` and `attachment`.
- An organization admin without project access trying a download in a browser. The matrix checks it for every operation.
- Real AWS S3 (Phase 22).

## Remaining issues

- **`next dev` timing for saved images.** A saved image takes about 3.2 seconds to show on `next dev` against the 2-second rule. It shows within the limit on the production build. As with Phase 10's field check, I kept the rule rather than loosen it for dev.
- **"Destination stream errored" lines in the dev server log.** Next.js prints these when a browser leaves in the middle of a download. On `next dev`, React runs effects twice, so the text preview's first request is always cancelled. The route already closes the file when the request is cancelled, and the lines hold no file data.
- **Archived projects (D12).** There is no archiving yet; the phase that adds it should refuse attachment changes in an archived project.
- **The limit is named `max_upload_megabytes`,** not `max_upload_bytes` as D26 said (see Architectural decisions).
- Carried over: the stale `.next/dev` sign-in loop (it appeared once this phase, after production builds), a single spec on a cold `next dev` failing in `beforeAll`, Phase 10's field-removal live check on `next dev`, and the backlog's "Open the full form" not carrying the sprint.

## Files

**New:**
- **Schema and migration:** `src/db/schema/files.ts`, `0018_files_and_attachments.sql` and its snapshot.
- **Infrastructure:** `src/infrastructure/files/` (storage service, disk, S3, long uploads), `src/infrastructure/scanning/clamav.ts`.
- **Modules:** `src/modules/files/` (`file-rules.ts`, `detect-kind.ts`, `stored-objects.ts`, `attachments.ts`, `downloads.ts`, `file-events.ts`).
- **Routes and actions:** `src/http/upload-route.ts`; `src/app/api/items/[itemId]/attachments`, `src/app/api/projects/[projectId]/attachments`, `src/app/api/attachments/[attachmentId]`; `src/app/items/attachment-actions.ts`.
- **Components:** `src/components/files/` (attachments section, create-form files, preview, PDF view, upload request), `src/components/editor/image-node.ts`, `src/components/rich-image.tsx`.
- **Tests:** `file-rules.test.ts`, `tests/integration/files/storage.test.ts` and `attachments.test.ts`, `phase-11-upgrade.test.ts`, `tests/e2e/attachments.spec.ts`, `tests/helpers/files.ts` and `sample-files.ts`.
- **Docs:** the plan and this report.

**Changed:**
- **Config and tooling:** `env.ts` and its test, `runtime.ts`, `startup.ts`, `tooling-env.ts` (browser tests' file folder), `.env.example`, `docker-compose.yml` (`test-s3`), the CI workflow (the S3 gateway), `package.json` and the lock file.
- **Schema and rules:** organizations (upload limit), item rules (history field), audit event definitions, error codes, the schema index.
- **Modules:** work items (create with files, text settling, item read, create options, history), field values (long text settling), organization settings (the limit), content (schema version 2), the background worker (byte removal and the hourly cleanup).
- **App and components:** the item screen, the create form and page, item actions, admin settings and actions, item fields, custom fields, item history, rich text display, the editor and its extensions, global styles (`.rich-image`, theme variables only).
- **Tests:** the matrix, the seed test, `logger.test.ts`, `content.test.ts`.
- **Docs:** `accepted-risks.md` (ADMIN-001, C2).

`git status` lists them all.
