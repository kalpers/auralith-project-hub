# Phase 4 Completion Report

**Status: accepted by the owner, 2026-12-02. Committed and pushed (`010b16c`, CI fix `8ef1dba`); CI passed.**

## Summary

The product now has SBUs, groups, projects, project roles and the project permission engine.

- Organization admins create SBUs and appoint their admins.
- SBU admins invite members, run groups and create projects.
- Project administrators change a project's details, decide who has access and adjust what Viewer and Member allow.

Every project check and every project list goes through one SQL definition of access. Missing and hidden projects give the same 404. Organization admins see no project they haven't been given.

C1 to C8 and D1 to D24 were built as approved on 2026-12-02. The differences decided while building are under Architectural decisions.

The SBU and group code is the Knowledge Hub's, ported and renamed. It was reworked for this product's permissions and its audit `sbu_id`, and spaces and pages were left out. The project, role and access code is new.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. No new packages (D24).

## Policies

- **One definition of access.** `projectAccess(userId)` in `src/modules/permissions/project-access.ts` gives every (project, permission) a person has. It covers:
  - only active accounts in the project's organization;
  - roles held through a direct grant, an SBU they belong to, or a group they are in;
  - Administrator on their own SBU's projects for SBU admins (C4).

  `requireProjectPermission`, `projectFilter` (lists) and `holdsOnProject` (lead checks) all use it. Access is never cached, so a change applies on the next request.
- **Missing and hidden are the same.** A missing project, a project in another organization and one the person can't browse all give `not_found`, and screens answer 404. A person who can browse but lacks the permission gets `forbidden`. Settings screens answer 404 to everyone without `project.administer`.
- **SBU groups end with SBU membership.** A membership in an SBU's group counts only while the person belongs to that SBU. Removal also deletes it in the same transaction (D3, 12.8).
- **Organization admins** manage SBU members and settings but get no project, SBU group or project list access through that role (D15, `README.md` 6). When they add themselves to an SBU or group that opens projects, a separate self-granted audit event is written. The SBU's admins get an account notice, and an email through the outbox when email is on (C2).
- **People search** (C5) is open only to people who administer an SBU, a group or a project, and to organization admins with `groups.manage` or `sbus.manage`. It needs at least 2 characters and returns at most 10 active people, with name and email only.
- **Audit** rows for SBUs, groups and projects carry `sbu_id` and IDs only. Role changes record the permission codes added and removed. No names, keys or descriptions are recorded (D23).

## Architectural decisions

As approved in `docs/Phase-4-Implementation-Plan.md`. Details decided while building, including four differences from the plan's wording:

- **Administrator's permissions aren't stored.** `project_role_permissions` holds Viewer and Member rows only, with a check constraint that permits nothing else. Administrator is all 13 codes in the engine. That makes D18's "fixed at all 13" a property of the schema rather than a rule to remember.
- **Grants combine.** Someone with several roles on a project, for example Viewer through their SBU and Member directly, gets everything those roles allow. The plan said "the highest role applies". With adjustable roles that can mean less than the union: a Viewer given Comment and a Member without it. The union also matches `README.md` 6 (grants only add). The settings screen says so.
- **Renaming a project needs SBU admin.** Project administrators change the lead, color and description. Changing the name also needs `sbu.create-project`, as in the Knowledge Hub. Names are unique per SBU, so a project admin from outside the SBU could otherwise learn names by trying them. The settings screen says who can rename.
- **The create form is on the SBU's page**, under "Create a project", shown only to people with `sbu.create-project`. The projects list links to it.
- **Notice kind spelling.** The account notice kind is `admin_self_granted` (the plan wrote `admin-self-granted`), matching the existing kinds `reset_link_created` and `two_step_removed`.
- **Navigation.** SBUs and Organization groups are in the administration sidebar (for `sbus.manage` and `groups.manage`). The top bar gains Projects and SBUs links for everyone, whose words hide below the `sm` width. Project screens have their own sidebar (Overview, Settings for administrators), which is a drawer on phones like the admin one.
- **Avatar colors (D12)** are eight `--color-project-*` tokens plus `--color-on-project` for the initials, in both modes. The create form suggests the next color by the SBU's project count.
- **Keys (D10).** The key follows the name until it is edited, then keeps what was typed, in capitals. A taken key gives "This key is in use." and keeps the form. Two people creating the same key at once are settled by the unique index, and the second is told the same thing.
- **Lead (D13).** It must be an active member of the SBU when the project is created, and able to browse when changed. If the lead later loses access, the settings screen warns and offers them as the current choice until another is picked.
- **Concurrent changes.** Detail and access changes use the project's version, and a stale form gives a conflict. Changes to one project lock its row first, so they take turns.

## Migrations

| Migration | Contents |
|---|---|
| `0004_sbus_groups_projects` | Tables `sbus`, `sbu_memberships`, `groups`, `group_memberships`, `projects`, `project_role_grants`, `project_role_permissions`, with name, key (`^[A-Z]{2,10}$`), length, color, template, role and one-grantee (`num_nonnulls`) checks; unique indexes on SBU names, group names (per SBU and per organization), project keys (per organization), project names (per SBU) and one grant per grantee per project. `audit_events.sbu_id` with `audit_events_sbu_time_index`. The `account_notices` kind check gains `admin_self_granted`. Generated. |

Reviewed and applied with `npm run db:migrate` to the development database, which held Phase 3 data. Existing rows needed no change. `db:generate` reports no changes. The runtime role's grants are table-level, and the integration tests ran as that role.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's 4 moderate findings |
| `npm run test:unit` | 359 passed (18 files) |
| `npm run test:integration`, as the runtime role | 819 passed (14 files) |
| `npm run test:e2e` against `next dev` | 24 passed. Two earlier runs, right after a restart and code changes, failed on the cold dev server before reaching project screens: sign-in timed out in two files and a page load was aborted in a third. The projects file then passed alone, and the next full run passed. Recorded here because I didn't find the cause. |
| `npm run test:e2e` with `CI=1` against the production build | 24 passed |
| `db:generate` | No changes; migration reviewed |
| Permission matrix | 27 protected operations for 14 kinds of actor (400 tests), from anonymous, invited, deactivated and ended-session accounts to the owning SBU's admin, another SBU's admin, the shared SBU's member, a group grantee, a direct Viewer and a direct Administrator. It fails if an operation is exported without an entry |
| Rules broken on purpose | Letting inactive accounts through `projectAccess` failed 4 tests; letting an SBU group outlive SBU membership failed 1; answering `forbidden` instead of `not_found` for a hidden project failed 38. Each was reverted and the tests passed again |
| Names in audit, outbox and logs | After the browser runs, no audit row (11 about SBUs, groups and projects) and no outbox row in the test database held a project, SBU, group or person name, an email address or a description. Project audit details hold IDs, the template and permission codes only |
| Theme tokens | 31 tokens pass the contrast test in both modes, including every project color with its initials. No raw colors |
| Atlassian names, icons, colors or copy | None in the changed and new files outside `docs/` |
| Secrets | None in the changed and new files |
| CI | The first push failed one browser test: on Linux, `/` at 320 px was 352 px wide. Phase 4's Projects and SBUs links left the top bar about 320 px wide on Windows, and Linux's wider fonts pushed it over. The short name in the top bar may now shrink and truncate, while the icons and person menu keep their size. Locally, with letter spacing widened to stand in for wider fonts, `/` measured 323 to 369 px before the fix and 320 px after. Lint, typecheck, unit tests (359), browser tests with `next dev` (24) and against the production build (24) pass. CI passed on `8ef1dba`, as reported by the owner, 2026-12-02 |

Tests ran in PowerShell.

## Tests executed

- **Unit:** key normalizing and suggestion; role defaults; which permissions each role may hold (Viewer only Comment, Member anything but administer, Administrator fixed); another SBU can't be Administrator; theme tokens including the project colors.
- **Integration:**
  - Access engine: through each kind of grant, a union of roles, C4, inactive accounts, other organizations, SBU groups after leaving the SBU, organization groups, and list filters agreeing with single checks.
  - 39 command tests:
    - SBU creation, members, invitations and the last-admin rule;
    - groups, including deletion removing their grants;
    - self-granting with its notice and email;
    - project creation (key taken, name taken, lead rules, default grant and permissions);
    - detail changes and renaming;
    - grants and role changes, with their audit rows;
    - deactivation, reactivation and anonymizing.
  - The permission matrix.
  - Every earlier test, unchanged except the migration test's table list.
- **Browser:**
  - Projects workflow: an organization admin creates an SBU and appoints its admin; the SBU admin invites a member, who accepts; the admin creates a group and a project, with the key following the name.
  - Sharing: the member sees the project; another SBU's member can't until it is shared as Viewer, and Administrator isn't offered for another SBU. Adding Comment to Viewer applies on the next page load.
  - Removal: taking someone out of the SBU ends their access at once.
  - Refusals: the organization admin, without a role, gets 404 for the project, and people without permissions get 404 for administration screens.
  - Every new screen joins the axe check in both modes and the 320 px check, as does the project drawer.

## Screenshots

The look-and-feel test saves every screen, including the new SBU, group, project and project settings screens, in both modes and at phone width. They aren't committed. To make them again:

```text
$env:SCREENSHOT_DIR = "<folder>"; npm run test:e2e
```

## Not tested

- Large numbers of projects, grants and groups. The access query is indexed on every join column, but list performance is measured in Phase 21.
- Screen readers by hand, Windows high-contrast mode, and browsers other than Chromium, as in Phase 3.
- Emailed self-grant notices through a real SMTP server. The outbox row is tested.

## Files changed

New:
- Docs: `docs/Phase-4-Implementation-Plan.md`, this report.
- Migration: `drizzle/migrations/0004_sbus_groups_projects.sql` and its snapshot.
- Schema: `src/db/schema/` (`sbus`, `groups`, `projects`).
- Modules: `src/modules/sbus/` (`sbus`, `admin-roles`), `src/modules/groups/groups.ts`, `src/modules/projects/projects.ts`, `src/modules/organization/people.ts`.
- Permissions: `src/modules/permissions/` (`project-permissions` and its test, `project-access`, `sbu-access`).
- Components: `src/components/` (`people-search`, `project-avatar`, `project-fields`, `project-key-fields`, `project-labels`, `project-sidebar`).
- Screens and actions: `src/app/sbus/`, `src/app/groups/`, `src/app/projects/`, `src/app/admin/groups/`.
- Tests: `tests/helpers/projects.ts`, `tests/helpers/project-accounts.ts`, `tests/integration/permissions/project-access.test.ts`, `tests/integration/permissions/project-matrix.test.ts`, `tests/integration/projects/`, `tests/e2e/projects.spec.ts`.

Changed:
- Schema: `src/db/schema/` (`audit-events`, `account-notices`, `index`), the migration journal.
- Auditing: `src/modules/auditing/` (new events, `sbuId`).
- Account notices: `src/modules/auth/` (`account-events`, `account-emails`).
- Users: `src/modules/organization/users.ts` (SBUs and grants on the user screen, deactivation and anonymizing).
- Permissions: `src/modules/permissions/organization-permissions.ts`.
- Theme: `src/app/globals.css`, `src/app/theme.test.ts`.
- Components: `src/components/` (`admin-sidebar`, `app-bar`, `fields`, `logo`, `nav-items`, `signed-in-page`).
- Screens and page data: `src/http/page-data.ts`, `src/app/admin/users/[userId]/page.tsx`.
- Tests: `tests/e2e/accounts.spec.ts`, `tests/e2e/look-and-feel.spec.ts`, `tests/helpers/look-accounts.ts`, `tests/integration/database/migrations-and-seed.test.ts`.
- Docs: `docs/Roadmap.md` (C3: 1.3 in Phases 4 to 8; C7 note), `docs/accepted-risks.md` (ADMIN-001, C8).

## Risks

- No new accepted risks. ADMIN-001's scope now names project content, kept with no new controls as approved (C8); its next review is Phase 5. DEV-001 is unchanged.
- An organization admin can still reach projects by adding themselves to an SBU or group. That is allowed, audited and reported to the SBU's admins (C2).
- People search shows name and email to administrators of any SBU, group or project, across the organization (C5).

## Remaining issues

- Phase 5 enforces the item permission codes, applies the template's item types, closes live streams on removal (C7) and reviews ADMIN-001 for work items. Phases 6 to 8 apply the template's workflow, board and backlog (C3).
- The cold-start browser test failures above, if they come back.
- From earlier phases: the owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies (Phase 22); integration tests leave `auralith_projects_seed_test`; confirm the GitHub repository is private; `CLAUDE.md`'s "Commands" section still says commands are "planned".

## Next-phase readiness

Ready to plan Phase 5 (work items) after owner review. Item screens should check permissions through `requireProjectPermission` and filter lists through `projectFilter`, adding restricted items on top of `projectAccess`. Each new operation joins `project-matrix.test.ts`.
