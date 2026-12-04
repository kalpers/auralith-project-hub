# Phase 11: Files and Attachments Implementation Plan

**Status: approved by the owner as recommended, 2026-12-03 (C1, C2 and D1 to D27).**

## Purpose

Add files (area 10):

- attachments on items, opened by anyone who can view the item, with every download checked and S3 files never public (10.1);
- a size limit set by organization admins, with risky types only downloading (10.2);
- previews for images, PDF, video, audio and text (10.3);
- images pasted or dragged into descriptions (10.4), with comments left to Phase 12 (C1);
- optional ClamAV scanning, off by default (10.5).

`README.md` 2 and 3 set the storage: one `FileStorageService` with disk and S3 adapters. `README.md` 7.8: files live outside PostgreSQL and `public/`, and every download is authorized.

This phase is marked "port". It adapts the Knowledge Hub's Phase 7 (files and storage). What is copied, changed and left out is listed under "What is ported from the Knowledge Hub".

## Starting state, checked 2026-12-03

- `main` at `00baa83`. Phase 10 accepted. Working tree clean.
- Migrations `0000` to `0017`. No file storage of any kind.
- Rich text is schema version 1 (`src/modules/work-items/content.ts`), without images (Phase 5 C3 said Phase 11 adds them as version 2). It is used by descriptions and by long text custom fields (Phase 10 left images in long text to this phase).
- The project permission `items.attach` already exists (Phase 4) and is in the Member defaults. `items.delete` exists and nothing uses it yet.
- Organization settings (`src/modules/organization/settings.ts`) hold the name and "require two-step", under `organization.manage-settings`.
- Links (Phase 9) set the pattern for item changes outside the field form: a history row, the item's `version` and `updated_at` bumped, and the item's `updated` live event after commit.
- Background work: the outbox, jobs and a repeat scheduler (`src/infrastructure/background/repeat.ts`).
- API routes: `auth`, `health`, `live`. No upload or download route.
- Compose runs PostgreSQL only. The Knowledge Hub's test S3 gateway listens on `127.0.0.1:7071`.
- `docs/accepted-risks.md`: ADMIN-001 names attachments (Phases 11 to 13) as a review trigger (C2). ITEMS-001 isn't triggered: attachments and images show no other item's key, and an image from another item is copied only when the reader can view it (D17). DEV-001 is unchanged.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | 10.4 says images can be pasted into descriptions **and comments**, but comments are Phase 12. | **Phase 11 builds rich text schema version 2 with images, used by descriptions and long text custom fields. Phase 12's comments use version 2 from the start, with images attached to the item the same way.** | Building comments now would build Phase 12 early. Version 2 is everything comments need. |
| C2 | ADMIN-001 lists attachments as a review trigger. An organization admin signed in as a user (through a reset link) can see, download, add and remove that user's attachments, restricted items included. | **Keep ADMIN-001, with its scope extended to attachments and images, and no new controls.** | Nothing new is reachable: attachments follow item access exactly, and the existing controls (audit, notice to the user, sessions ended) still apply. |

## Decisions for the owner

### Storage (ported)

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Storage? | **One `FileStorageService` with disk and S3 adapters, chosen by `FILE_STORAGE` (`disk` or `s3`), read in `src/config/`. Both adapters pass one shared set of tests.** | `README.md` 2 and 3. Ported as is. |
| D2 | Stored names? | **Random IDs. Filenames live only in the database.** | No name can escape the folder or reveal anything. |
| D3 | Disk? | **`FILE_DIRECTORY`, required for disk, refused if inside `public/`, `.next/` or the project's source. Written to a temporary name, flushed, then renamed.** | A crash leaves no half files. `.env.example` uses `.local/files`. |
| D4 | S3? | **`S3_BUCKET`, `S3_REGION`, optional `S3_ENDPOINT`, and optional keys (both or neither). Without keys, the machine's role is used. The bucket must block public access; the AWS guide (Phase 22) says how. S3's own encryption.** | Works on AWS without stored keys. |
| D5 | Testing S3? | **Versity S3 Gateway (`versity/versitygw:v1.11.0`, Apache-2.0) as a `test-s3` Compose service on `127.0.0.1:7072`, and in CI. Tests only; the app never uses it.** | Same gateway as the Knowledge Hub, on a different port so both can run. Real AWS is tested in Phase 22. |

### Uploading

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D6 | How uploads arrive? | **A route `POST /api/items/[itemId]/attachments`, one file per request, streamed to storage, never held in memory. It checks sign-in, the request's origin and `items.attach` on the item before reading the body. A hidden and a missing item give the same 404. The Knowledge Hub's hook allowing requests up to an hour is ported.** | Size, kind and scanning are enforced in one place. A server action buffers the body and has a size cap. |
| D7 | Size limit (10.2)? | **100 MB by default. Organization admins set 1 to 500 MB in organization settings (`organization.manage-settings`), audited. Counted while streaming; the upload stops at the limit.** | 10.2. Same range as the Knowledge Hub. |
| D8 | Order of steps? | **A stored object row is written first (pending), then the bytes are stored and scanned, then one transaction attaches it to the item, writes history and bumps the version. No network call inside the transaction.** | `CLAUDE.md`. Nothing stored is ever lost track of: a failed attach leaves a pending object the cleanup removes (D18). |
| D9 | Kind of file? | **Decided from the first bytes (`file-type`), never from the name or what the browser says. Plain text is recognized only when the first 8 KB is valid UTF-8 with no NUL bytes.** | 10.2. A renamed HTML file must not run. |
| D10 | Scanning (10.5)? | **If `CLAMAV_HOST` is set, each upload is scanned before it is attached. Infected files are refused and audited (IDs only). If the scanner can't be reached, uploads are refused. Off by default, with a note in organization settings that scanning is off. The Knowledge Hub's small client for ClamAV's network protocol is ported.** | 10.5. Failing open would defeat it. |
| D11 | Limits? | **200 attachments per item, 5 uploads at once per person, 100 images per description or long text field.** | Bounds work and storage. Quotas and request rates are Phase 20. |

### Attachments

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D12 | Who may do what? | **See, preview and download: view the item. Add: `items.attach`. Remove: the uploader while they hold `items.attach`, or anyone with `items.delete`. No changes in an archived project. Restricted items follow their restriction.** | 10.1, 12.2 and `README.md` 6. Matches "delete own" and "delete any" without new permissions. |
| D13 | Filenames? | **Up to 200 characters, path parts and control characters removed. The same name may be attached twice; both are kept and listed with their time and uploader. Images pasted without a real name are named `pasted-image-YYYYMMDD-HHMMSS.png` (or the real extension).** | Attachments on an item have no versions, unlike the Knowledge Hub's page files. Browsers call every pasted image `image.png`. |
| D14 | Removing? | **After confirmation, the attachment leaves the item at once and a history row records it. Its row stays (marked removed, so history can still name it); its bytes are removed through the outbox after commit, once no other attachment uses them. No attachment trash.** | The item trash (2.10) is Phase 18 and covers items, not attachments. Bytes are removed after commit, with retries, as `CLAUDE.md` asks. |
| D15 | History? | **A new history field `attachment`. Its from and to values hold the attachment ID. The history view shows the filename, with "(removed)" once removed.** | 9.3. IDs only, as links and custom fields do. |
| D16 | The item screen? | **An "Attachments" section: list with name, size, uploader and time; drag files onto it or choose them; progress shows only to the uploader; the attachment appears for everyone when done. Opening one shows its preview (D19) with Download.** | 10.1 and 10.3 where people already work on the item. |

### Images in rich text

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D17 | Schema version 2? | **Version 1 plus an image block: `attachmentId`, `alt` (up to 500 characters, optional, asked for by the editor) and `width` (optional). The version 1 parser stays and old content still reads. Descriptions and long text fields save version 2 from now on. The server refuses an image whose attachment isn't on the same item, with one exception: an image pasted from another item is copied to this item (a new attachment sharing the stored bytes) if the person can view that item, and otherwise left out with a message saying so.** | `README.md` 4: a versioned schema, older versions readable. An image may show only its own item's file, so restricting or removing another item can't leak or break it. |
| D18 | Images and files added before the item exists? | **On the create form, pasted images and chosen files upload as pending objects of their uploader only, and are attached when the item is created. Pending objects older than 24 hours are removed by an hourly job.** | Images can be pasted while writing a new item. Nobody else can see a pending object. |
| D19 | Previews (10.3)? | **Shown in the browser: PNG, JPEG, GIF, WebP and AVIF images; MP4 and WebM video; MP3, Ogg and WAV audio. PDF: drawn to a canvas by `pdfjs-dist` with its scripting off, loaded only when a preview opens. Text: the first 1 MB as plain text. Everything else, including HTML, SVG, XML, scripts, PDF itself and Office files, only downloads.** | 10.2 and 10.3. PDF and text previews never open the file as a page. |
| D20 | Download headers? | **`X-Content-Type-Options: nosniff`, a content policy allowing nothing (`default-src 'none'; sandbox`), same-origin only, `attachment` unless the kind is in the D19 browser list, and `Cache-Control: private, no-cache` so access is rechecked each time.** | Two independent guards against a file running as a page. |
| D21 | Downloads? | **`GET /api/attachments/[attachmentId]`, through the web process, with byte ranges for video and audio. Access is checked on every request. Missing, hidden, removed and pending-of-someone-else give the same 404. No links straight to S3.** | 10.1. A direct link would keep working after access is removed. |
| D22 | Image sizes and metadata? | **Originals shown, loaded as they scroll into view, with width and height read at upload (`image-size`) so the page doesn't jump. Nothing is resized or stripped. The upload help says photos may hold a location.** | Changing people's files silently would surprise them; resizing needs `sharp`, which v1 can do without. |
| D23 | An image whose attachment was removed? | **The description shows "This image was removed". Removing an attachment used in the description or a field warns first.** | The description isn't rewritten without the editor's knowledge. |

### Live updates, audit, migration and packages

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D24 | Live updates? | **Adding or removing an attachment sends the item's `updated` event after commit. Events carry IDs only and are rechecked per reader.** | Same rules as every other item change. |
| D25 | Audit? | **New audit events: `files.infected-refused` (item and uploader IDs) and `organization.upload-limit-changed` (old and new size). Adding and removing attachments are kept in history, not audit. Filenames, checksums and contents never reach audit, logs or the outbox.** | Item edits live in history (Phase 9 D22, Phase 10 D20). |
| D26 | Migration? | **One generated migration: `stored_objects`, `item_attachments`, `organizations.max_upload_bytes` (default 100 MB, checked 1 to 500 MB), and `attachment` in the history field check. Tested over Phase 10 data.** | Nothing to backfill. |
| D27 | New packages? | **`@aws-sdk/client-s3` and `@aws-sdk/lib-storage` 3.1184.0 (Apache-2.0), `pdfjs-dist` 6.5.438 (Apache-2.0), `file-type` 22.3.0 and `image-size` 2.3.0 (MIT). Licenses of the installed tree checked before the build.** | The Knowledge Hub's set, at today's versions. All free and AGPL-3.0 compatible. |

## What is ported from the Knowledge Hub

| Knowledge Hub file | Here | Changes |
|---|---|---|
| `src/infrastructure/files/file-storage.ts`, `disk-storage.ts`, `s3-storage.ts` | Same paths | Renamed to this product; config names unchanged |
| `src/infrastructure/files/long-uploads.ts` | Same path | None |
| `src/infrastructure/scanning/clamav.ts` | Same path | None |
| `src/modules/files/detect-kind.ts`, `downloads.ts` (headers, ranges) | `src/modules/files/` | Inline list from D19 |
| `src/modules/files/uploads.ts`, `stored-files.ts` | `src/modules/files/` | Items instead of pages; no versions; pending objects per uploader |
| `src/modules/files/file-rules.ts` | `src/modules/files/file-rules.ts` | Filename rules without per-page uniqueness (D13) |
| `src/components/file-preview.tsx`, `file-upload.tsx` | `src/components/` | Rebuilt on Phase 3's shared components and tokens |
| Config entries for `FILE_*`, `S3_*`, `CLAMAV_*`, `TEST_S3_ENDPOINT` | `src/config/env.ts` | Test endpoint `127.0.0.1:7072` |
| `tests/integration/files/storage.test.ts`, `tests/helpers/sample-files.ts` | Same paths | Retested here |

**Left out:** file versions and "use newest version" (Knowledge Hub C2), draft visibility (C1, there are no drafts here), the page file list, space trash, restore and purge, video and file blocks in content, the profile photo upload, and the file list macro.

## Tables

| Table | Purpose |
|---|---|
| `stored_objects` | Organization, random storage key, size, kind, checksum, width and height, scan result, uploader, created at, attached or pending |
| `item_attachments` | Organization, item, stored object, filename, uploader, created at, removed at and by |

Also: `organizations.max_upload_bytes` and `attachment` in the history field check.

## Rules

- An attachment's rights come only from its item, through `itemAccess` and `requireItemPermission`.
- Missing, hidden, removed and pending attachments, and attachments of hidden items, give one answer.
- Nothing uploaded is ever served as HTML, script, SVG or XML that can run.
- Filenames, checksums and contents never reach logs, audit or the outbox.
- Uploads check origin. The server never fetches an address.
- Stored bytes are written and removed outside transactions.

## In scope

1. The storage service, both adapters and the test gateway (D1 to D5).
2. Uploads, limits, kinds and scanning (D6 to D11).
3. Attachments on the item screen, removal and history (D12 to D16).
4. Rich text version 2 with images in descriptions and long text fields, including the create form (D17, D18, D22, D23).
5. Previews and authorized downloads (D19 to D21).
6. The upload limit and scanning note in organization settings (D7, D10).
7. Live updates, audit and the migration (D24 to D26).

## Out of scope

Images in comments (Phase 12, C1); notices about attachments (Phase 13); searching filenames or inside files (Phase 14 and area 10 Later); moving, cloning, deleting and trashing items with their attachments (Phase 18); CSV (Phase 19); quotas, request rates and backups of stored files (Phase 20); the AWS guide and bucket setup (Phase 22); resizing, video conversion, Office previews; moving files between disk and S3.

## Tests

- **Unit:** filenames; kinds from first bytes, including disguised, double-kind and non-UTF-8 text files; download headers and ranges; schema version 2 and its checker (images, alt, width, wrong attachment); version 1 still parses; the ClamAV client's replies; the size setting's range.
- **Integration:**
  - both adapters against one set of tests (disk and the S3 gateway): write, read, ranges, delete, missing objects;
  - uploads: streaming, the limit, broken and simultaneous uploads, the 5-at-once and 200-per-item caps, memory while uploading 100 MB;
  - attachments: add, remove (own and any), history, version bump, archived project refused, rollback leaves a pending object that cleanup removes;
  - images: description and long text field save with own attachments, refuse others, copy from a visible item, leave out from a hidden one; pending uploads attached on create and invisible to others; removed image shows as removed;
  - scanning: clean, infected and unreachable (a fake scanner in tests, plus a manual run with a real ClamAV and the harmless EICAR file);
  - live hub: attachment events reach only readers of the item;
  - upgrade over Phase 10 data: tables created, items and history unchanged, the new checks hold.
- **Permission matrix:** every new read (attachment list, download, preview, pending object) and command (upload, remove, the upload limit) for every existing actor, with hidden and missing items and attachments compared exactly, including the restricted item and its subtask.
- **Access loss:** a download is refused at once after the reader loses access or the item is restricted.
- **Browser:** upload a file and see it in a second browser live; paste and drag an image into a description, save, and see it; paste an image into a new item's description and create it; previews of an image, PDF, video, audio and text; hostile HTML, SVG, PDF and a disguised file run nothing and only download; remove an attachment used in the description; an organization admin with no project access can't download; axe on the new screens in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, licenses of everything installed
- [ ] Unit and integration tests, in PowerShell, as the runtime role, with disk and with the S3 gateway
- [ ] Browser tests with `next dev` and against the production build
- [ ] ClamAV tested with a real scanner and the EICAR file
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 10 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No filenames, checksums, contents or secrets in audit, outbox, logs or the repository
- [ ] No raw colors; new tokens (if any) pass the contrast test
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 11? |
|---|---|
| `next dev` live timing for field setup checks, near the 2-second limit (Phase 10) | No; reported as runs come out |
| The backlog's "Open the full form" doesn't carry the sprint (Phase 10) | No |
| The stale `.next/dev` sign-in loop and a cold `next dev` `beforeAll` timeout | No |
| The owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |

## Required Phase Completion Report

`docs/Phase-11-Completion-Report.md`, with the same sections as before.
