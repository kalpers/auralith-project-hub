# Accepted Technical Risks

Each entry needs owner approval and records an ID, scope, decision, controls and review triggers.

Risks accepted in Auralith Knowledge Hub don't carry over. Where ported code brings one (such as its ADMIN-001, impersonation by an organization admin), the phase plan raises it again for a decision here.

## ADMIN-001: Impersonation by an organization admin

| | |
|---|---|
| Scope | Phase 2, C4. An organization admin can make a password reset link and remove two-step sign-in, so they can sign in as a user and act as them. Without email they could also dismiss the user's notices. By changing the email address first, they could redirect emailed notices. From Phase 4 (C8), this includes the user's projects: signed in as the user, the admin sees and changes the projects, SBUs and groups that user can, with the user's project roles. From Phase 5 (C7), it includes the user's work items, among them restricted items the user is allowed into: the admin can read and change them, restrict them and answer access requests as the user. From Phase 11 (C2), it includes those items' attachments and images: the admin can open, download, add and remove them as the user, and see the user's own create-form uploads before they are attached. From Phase 12 (C3), it includes comments, reactions and work logs: the admin can read, write, edit and delete comments, react, and log, correct and remove work as the user, and these show the user's name. From Phase 13 (C3), it includes notifications, watches and notification choices: the admin can read the user's notifications, mark them read so they are missed, watch and unwatch items, and turn off the user's notification emails. From Phase 14 (C6), it includes saved filters and bulk edits: the admin can read, change, share and delete the user's private saved filters, and run bulk edits of up to 1,000 items as the user, which show in history under the user's name and are audited as started by them. From Phase 15 (C4), it includes versions and components: with the user's project roles, the admin can create, edit, release, unrelease, archive and delete versions, create, edit and delete components, and change items' versions and components as the user. |
| Decision | Accepted by the owner, 2026-12-02 (Phase 2 plan). Reviewed for projects and kept, with the scope above and no new controls, 2026-12-02 (Phase 4 plan, C8). Reviewed for work items and kept, with no new controls, 2026-12-02 (Phase 5 plan, C7). Reviewed for attachments and kept, with no new controls, 2026-12-03 (Phase 11 plan, C2). Reviewed for comments, reactions and work logs and kept, with no new controls, 2026-12-05 (Phase 12 plan, C3). Reviewed for notifications and watching and kept, with no new controls, 2026-12-05 (Phase 13 plan, C3). Reviewed for saved filters and bulk edit and kept, with no new controls, 2026-12-05 (Phase 14 plan, C6). Reviewed for versions and components and kept, with no new controls, 2026-12-06 (Phase 15 plan, C4). |
| Controls | Every step is audited, and the runtime database role can't change or remove audit rows. The user gets an in-app notice, and an email when email is on, for a reset link, two-step removal, an email address change and a password reset. These security notices are account notices, outside the notification choices, and can't be switched off (Phase 13 D2). Notifications show only what the user can already view. A reset keeps two-step sign-in and ends the user's sessions. Links work once and expire. Organization admins still get no access to project work through this role; once projects exist (Phase 4), an admin signed in as a user sees what that user can see. Until the audit viewer (Phase 20), the audit rows are visible only in the database. |
| Review triggers | The audit viewer (Phase 20), SSO, any new admin action on accounts, or a report of misuse. |

## ITEMS-001: Sequential item keys show that a number exists

| | |
|---|---|
| Scope | Phase 5, C8. Item numbers are sequential and never reused (2.2), so someone who can see `WEB-7` and `WEB-9` can infer that `WEB-8` exists, even when it is restricted or in a project they can't browse. Nothing else about it can be learned. |
| Decision | Accepted by the owner, 2026-12-02 (Phase 5 plan, C8). Reviewed for Phase 9 (C3), 2026-12-03, and kept unchanged by the owner: links, the epic field and picker, epic children, the timeline, epic lanes, the epics panel and history show another item's key only when the reader can view it, and leave out a hidden item entirely. Reviewed for Phase 14 (C3), 2026-12-05, and kept unchanged by the owner: in filters, quick find, saved filters and bulk edit, an item key the reader can't view is treated exactly like a missing one, with the same message, and results, counts, sort order and paging use only viewable items. The permission matrix compares hidden and missing keys. |
| Controls | Every response for a hidden item is identical to a missing one: the item screen, its live stream, every command, and Request access, which always gives the same answer and is limited to 20 open requests per person (D4, D25). Lists, counts, label suggestions and live events include only items the reader can view. The permission matrix compares hidden and missing responses exactly. |
| Review triggers | Exports (Phase 19), moving items between projects and key redirects (Phase 18), or any new place an item key or number is shown. |

## DEV-001: Moderate findings in development tools

| | |
|---|---|
| Scope | Phase 0 and 1. `npm audit` reports 4 moderate findings, all from the old `esbuild` that `drizzle-kit` bundles through `@esbuild-kit/esm-loader` and `@esbuild-kit/core-utils` (GHSA-67mh-4wv8-2f99: a website can send requests to esbuild's development server and read the responses). |
| Decision | Accepted by the owner, 2026-12-02 (Phase 1 plan, carried over from Phase 0). |
| Controls | Development dependency only: not in the build or the running app, and `npm audit --omit=dev` reports 0. The project never starts esbuild's development server; `drizzle-kit` uses esbuild only to read the schema files. No `npm audit fix --force`, which would install an old, incompatible `drizzle-kit`. |
| Review triggers | A `drizzle-kit` release without the old `esbuild`, a finding above moderate, or any finding reported by `npm audit --omit=dev`. |
