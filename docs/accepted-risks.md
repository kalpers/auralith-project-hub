# Accepted Technical Risks

Each entry needs owner approval and records an ID, scope, decision, controls and review triggers.

Risks accepted in Auralith Knowledge Hub don't carry over. Where ported code brings one (such as its ADMIN-001, impersonation by an organization admin), the phase plan raises it again for a decision here.

## ADMIN-001: Impersonation by an organization admin

| | |
|---|---|
| Scope | Phase 2, C4. An organization admin can make a password reset link and remove two-step sign-in, so they can sign in as a user and act as them. Without email they could also dismiss the user's notices. By changing the email address first, they could redirect emailed notices. From Phase 4 (C8), this includes the user's projects: signed in as the user, the admin sees and changes the projects, SBUs and groups that user can, with the user's project roles. |
| Decision | Accepted by the owner, 2026-12-02 (Phase 2 plan). Reviewed for projects and kept, with the scope above and no new controls, 2026-12-02 (Phase 4 plan, C8). |
| Controls | Every step is audited, and the runtime database role can't change or remove audit rows. The user gets an in-app notice, and an email when email is on, for a reset link, two-step removal, an email address change and a password reset. A reset keeps two-step sign-in and ends the user's sessions. Links work once and expire. Organization admins still get no access to project work through this role; once projects exist (Phase 4), an admin signed in as a user sees what that user can see. Until the audit viewer (Phase 20), the audit rows are visible only in the database. |
| Review triggers | Work items (Phase 5), the audit viewer (Phase 20), SSO, any new admin action on accounts, or a report of misuse. |

## DEV-001: Moderate findings in development tools

| | |
|---|---|
| Scope | Phase 0 and 1. `npm audit` reports 4 moderate findings, all from the old `esbuild` that `drizzle-kit` bundles through `@esbuild-kit/esm-loader` and `@esbuild-kit/core-utils` (GHSA-67mh-4wv8-2f99: a website can send requests to esbuild's development server and read the responses). |
| Decision | Accepted by the owner, 2026-12-02 (Phase 1 plan, carried over from Phase 0). |
| Controls | Development dependency only: not in the build or the running app, and `npm audit --omit=dev` reports 0. The project never starts esbuild's development server; `drizzle-kit` uses esbuild only to read the schema files. No `npm audit fix --force`, which would install an old, incompatible `drizzle-kit`. |
| Review triggers | A `drizzle-kit` release without the old `esbuild`, a finding above moderate, or any finding reported by `npm audit --omit=dev`. |
