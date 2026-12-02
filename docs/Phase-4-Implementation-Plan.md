# Phase 4: SBUs, Groups, Projects and the Permission Engine Implementation Plan

**Status: approved by the owner as recommended, 2026-12-02 (C1 to C8 and D1 to D24).**

## Purpose

Create SBUs, groups and projects, and the one place that decides what a person can do in a project (1.1, 1.2, 1.4, 12.1 to 12.4, 12.8, and SBU admin invitations from 16.1, deferred here by Phase 2 C1). Projects hold no work items yet; Phase 5 adds them and restricted items on top of this engine.

This phase ports the Knowledge Hub's Phase 3 (SBUs, groups, spaces and the permission engine, accepted at `dc7c045`), with spaces replaced by projects and per-permission grants replaced by project roles (12.3). Later Knowledge Hub fixes to the same files were reviewed (`0f186b5`, `0e2388e`, `12855d0`, `ff0e40a`, `021a6a7`); they concern pages, templates, moves and load tests, and only the load-test indexes are relevant (D23).

## Starting state, checked 2026-12-02

- `main` at `91c7407`, Phase 3 accepted, CI passed as reported by the owner. Uncommitted: the Phase 3 report's status lines.
- Tables: `organizations`, `users`, `organization_role_assignments`, `user_sessions`, `account_links`, `two_step_credentials`, `two_step_recovery_codes`, `account_notices`, `audit_events`, `outbox_events`, `idempotency_keys`, `background_jobs`. Migrations `0000` to `0003`.
- `src/modules/permissions` holds organization permissions only (`authorize.ts`, `organization-permissions.ts`): one `admin` role, five permissions. The permission matrix covers 27 operations for 8 kinds of actor.
- `audit_events` has no `sbu_id`. Audit details are checked by `audit-event-definitions.ts` and hold IDs and small values only.
- `account_notices` has four security kinds. There are no in-app notifications (Phase 13).
- Phase 2 D17: only organization admins can list users.
- Screens: start page, account, users, a user, organization settings, and the signed-out screens, all on Phase 3's shell. Only administration screens have a sidebar.
- `docs/accepted-risks.md`: ADMIN-001 and DEV-001. ADMIN-001 lists "Projects and work items (Phase 4 and 5)" as a review trigger.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | No approved feature says who creates SBUs or appoints their first admin. | **Organization admins create and rename SBUs and appoint SBU admins. SBU admins can appoint other admins in their SBU.** | Someone must. Same as the Knowledge Hub (its C1). |
| C2 | Organization admins get no automatic project access (`README.md` 6), but C1 and organization groups (12.1) let them add themselves to an SBU or a group that has it. Project Decisions allows this if audited. | **Allow it. Audit it as a separate self-granted access event, and tell the SBU's admins: an account notice at their next sign-in (a new kind, `admin-self-granted`) and an email through the outbox when email is on.** Adding yourself to a group tells the admins of every SBU whose projects the group can open. | The Knowledge Hub told admins through in-app notifications, which arrive here only in Phase 13. Account notices already exist and are shown until dismissed. Phase 13 can move this onto notifications. |
| C3 | 1.3 (project templates: Scrum, Kanban, Basic) is approved but in no roadmap phase. A template sets the workflow (Phase 6), item types (Phase 5) and board (Phase 7), which don't exist yet. | **Ask for the template when a project is created and store it on the project (`template`: `scrum`, `kanban`, `basic`). Phases 5 to 8 each apply it to the part they build, for new and existing projects. Add 1.3 to Phases 4 to 8 in the roadmap.** | A project made now must not need a second choice later. Storing the choice is a column, not a placeholder table. |
| C4 | 12.4 makes SBU admins Administrators of a new project, but 12.3 lets project admins change grants, so an SBU admin could be removed from their own SBU's project. `README.md` 6 assumes SBU admins manage their projects. | **SBU admins always hold Administrator on their SBU's projects. It is shown in the access list but can't be removed there; it ends when they stop being an SBU admin.** | 1.1 makes SBU admins responsible for their SBU's projects. Same as the Knowledge Hub (its C4). |
| C5 | Granting roles to people and choosing a lead needs a way to find them, but Phase 2 D17 shows the user list only to organization admins. | **People who administer an SBU, a group or a project can search active users by name or email: at least 2 characters, at most 10 results, name and email only.** Others can't. | Needed for 1.2 and 12.3. No bulk list is exposed. The Knowledge Hub's version reached everyone through personal spaces; here it stays with administrators. |
| C6 | 12.2 lists 13 project permissions, but most guard work that arrives in later phases (create, edit, transition, assign, comment, attach, log work, delete, sprints, releases). | **Define all 13 codes now, with role defaults and per-project adjustment (12.3). Phase 4 enforces only browse and administer; each later phase enforces its own codes through this engine.** | 12.2 and 12.3 are in this phase. The codes are data in the engine, not a later phase's feature, and project admins can set roles once instead of again in each phase. |
| C7 | 12.8 says removal from an SBU ends access at once "including live board updates", but live updates come in Phase 5. | **Removal ends access at the next request, in the same transaction as the removal. Phase 5 closes open streams.** Note it in the roadmap. | No stream exists yet. Access is never cached, so nothing else is needed now. |
| C8 | ADMIN-001 must be reviewed now (its trigger). Once projects exist, an organization admin who signs in as a user through a reset link sees that user's projects. | **Keep ADMIN-001 accepted, with its scope updated to name project content, and no new controls.** The audit and the user's notice already show the takeover; the admin sees no more than the user. | The risk was accepted knowing projects would follow ("an admin signed in as a user sees what that user can see"). Phase 5 must review it again for work items. |

## Decisions for the owner

### SBUs and groups

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Who sees SBU names? | **Every active user. An SBU's members are visible only to its admins and organization admins.** | Sharing with another SBU (1.4) needs its name. |
| D2 | SBU permissions? | **Organization: `sbus.manage`, `groups.manage`. SBU, from SBU admin: `sbu.view-members`, `sbu.manage-members`, `sbu.manage-groups`, `sbu.manage-settings`, `sbu.create-project`.** | 1.1, 12.1. Same shape as the Knowledge Hub, with `create-project` for `create-space`. |
| D3 | SBU groups? | **Members must belong to the SBU. Leaving the SBU removes them from its groups in the same transaction.** | Required for 12.8. |
| D4 | Removing someone from an SBU? | **Ends access through the SBU and its groups at once, then shows the person's remaining direct and organization-group grants on that SBU's projects, each removable there.** Organization-group grants are shown but changed by organization admins. | 12.8. |
| D5 | Last SBU admin? | **An SBU admin can't remove or demote the last active admin. An organization admin can.** | Prevents accidents; an organization admin can appoint a replacement. |
| D6 | SBU admin invitations? | **The invited person is an SBU member from the start, with no access until they accept. An address that already has an active account is added directly.** | 16.1 (Knowledge Hub 13.3), Phase 2 C1. |
| D7 | Invitation links made by SBU admins? | **Only for an invited person with no other SBU, group, role or grant. Another SBU adding the person cancels a link already handed over. SBU admins never make reset links.** | Otherwise one SBU's admin could take over an account with another SBU's access. Includes the Knowledge Hub's fix for links already handed over. |
| D8 | Deleting SBUs and groups? | **Groups can be deleted after showing how many projects they reach (a count, never names). SBUs can't be deleted.** | No approved feature covers deleting an SBU, and projects would be left without one. |
| D9 | Deactivation and anonymizing? | **Deactivation removes SBU admin roles and keeps memberships and grants, which have no effect until reactivation; the reactivation screen lists what returns. Anonymizing also removes memberships and grants. A former lead shows as "Former user".** | Matches Phase 2, where the admin role isn't restored. |

### Projects

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D10 | Project addresses and keys? | **`/projects/{KEY}`. Keys are 2 to 10 letters A to Z, entered in any case and stored in capitals, unique across the organization. A taken key is refused with "This key is in use", which reveals only that the key exists.** Names are unique within an SBU only. | 1.2. Keys are already public in item keys. Organization-wide unique names would reveal hidden projects. Key changes and redirects come with 1.7 (Phase 18). |
| D11 | Project details? | **Name (1 to 80 characters), key, lead, plain-text description (at most 2,000 characters), avatar color and template (C3).** | 1.2. The rich editor arrives with work items (Phase 5); a project description doesn't need it. |
| D12 | Avatar colors? | **Eight named project colors added as theme tokens in both modes, with initials of the key in text that passes the contrast test.** Chosen from a picker; a new project gets the next color in turn. | Phase 3 forbids raw colors. Named tokens keep dark mode working. |
| D13 | Project lead? | **Any active person who can browse the project. The lead is a field with no permissions of its own.** If they lose access, they stay lead and the settings screen says they no longer have access. | 1.2. Later phases use the lead as a default assignee; access comes only from roles. |
| D14 | Who changes a project's details? | **`project.administer`. The template can't be changed after creation (1.3).** | 12.2. |
| D15 | Can organization admins list projects? | **No, not even names, unless granted access like anyone else (C2).** | `README.md` 6. Deletion (1.6) is decided in Phase 18. |

### Roles and permissions

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D16 | Permission codes? | **`project.browse`, `items.create`, `items.edit`, `items.transition`, `items.assign`, `items.be-assigned`, `items.comment`, `items.attach`, `items.log-work`, `items.delete`, `sprints.manage`, `releases.manage`, `project.administer`.** Every permission includes browse. | 12.2, as `domain.action`. |
| D17 | Role defaults? | **Viewer: browse. Member: browse, create, edit, transition, assign, be assigned, comment, attach, log work. Administrator: all 13.** | Delete, sprints and releases are given on purpose. Project admins can widen Member (D18). |
| D18 | What can project admins adjust (12.3)? | **Viewer: browse and comment only. Member: any permission except administer. Administrator: fixed at all 13.** Changes apply at once and are audited with the codes added and removed. | A shared "Viewer" SBU (1.4) must not quietly become an editor. A fixed Administrator role means no one can lock every admin out. |
| D19 | Who can be granted a role? | **The owning SBU (its members), other SBUs (1.4, Viewer or Member only), organization groups, the owning SBU's groups, and any active person.** Not another SBU's groups. One role per grantee per project; the highest role across all of a person's grants applies. | Another SBU's admins would otherwise control access to this project through their group. 12.3. |
| D20 | New project? | **A Member grant to the owning SBU, plus C4.** The creator, who is an SBU admin, therefore administers it. | 12.4. The grant is visible and can be changed. |
| D21 | How is access decided? | **One SQL definition of a person's project permissions (active account, grants through SBU, group or person, role permissions for that project, C4), used for single checks and list filters alike. Missing and hidden projects give the same `not_found`; a visible project without the permission gives `forbidden`.** Never cached between requests. | `README.md` 6. Two definitions would drift. Phase 5 adds restricted items (12.5) to this definition. |
| D22 | Who sees a project's access list? | **People with `project.administer`.** It names other SBUs, groups and people; never another SBU's members. | Same as the Knowledge Hub. Assignee pickers in Phase 5 decide what members see. |

### Other

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D23 | Audit? | **Add `audit_events.sbu_id`, set at the time of the event for every event about an SBU, its groups or projects. New events for SBUs, groups, memberships, projects, grants and role changes, with IDs and permission codes only, never names or descriptions.** Add the index the Knowledge Hub's load test needed (`sbu_id`, `occurred_at`). | 16.3: SBU admins see their SBU's audit (Phase 20). It can't be added to append-only rows later. |
| D24 | New packages? | **None.** | Nothing needs one. |

## What is ported from the Knowledge Hub

| Copied and renamed | Changed | Left out |
|---|---|---|
| `modules/sbus` (SBUs, members, admin roles, invitations, access review), `modules/groups`, `permissions/sbu-access`, the SBU and group schema, their screens, tests and test helpers | `space-access` and `space-permissions` become `project-access` and `project-permissions`, with roles (D16 to D19) instead of per-permission grants; spaces become projects with key, lead, color and template; self-granted access tells admins through account notices (C2); people search limited to administrators (C5) | Personal spaces and their backfill, company-wide "everyone" grants, archiving (Phase 18), page and file access, content templates, moves and deletes |

## Tables

| Table | Purpose |
|---|---|
| `sbus` | Name, version |
| `sbu_memberships` | SBU, user, role (`member`, `admin`) |
| `groups` | Name, optional SBU (none means organization), version |
| `group_memberships` | Group, user |
| `projects` | SBU, key, name, description, lead, color, template, version |
| `project_role_grants` | Project, role (`viewer`, `member`, `administrator`), exactly one of user, group or SBU |
| `project_role_permissions` | Project, role, permission code: each project's adjusted defaults, filled at creation |

- Check constraints: key format; role and template values; one kind of grantee per grant; one grant per grantee per project; permission codes from D16; Viewer holds only browse and comment; Administrator rows can't be removed (checked in the command and by a test).
- D3, D7, D19 and C4 cross tables, so they are checked in the command under a lock and tested with simultaneous changes.
- `audit_events.sbu_id` (D23) and the `admin-self-granted` notice kind (C2).

## Screens

On Phase 3's shell and shared components, each joining the screen list in `look-and-feel.spec.ts`:

- **Top bar:** a Projects link.
- **Projects:** those I can browse, grouped by SBU, with key, name, lead and color. SBU admins see Create project.
- **Create project:** name, key (suggested from the name), template, lead, color, description.
- **Project:** a project sidebar through `SidebarFrame` with Summary and Settings. Summary shows the details and "No work items yet".
- **Project settings** (administer): details; access (grants with roles, add and remove, the SBU admins shown as fixed); roles (the permission table per role, D18).
- **SBUs** (organization admins and SBU admins): list, and an SBU's members, admins, groups, invitations and projects.
- **Groups:** organization groups (organization admins) and SBU groups (inside the SBU).
- The administration sidebar gains SBUs and Groups for those allowed.

## Rules

- Every change locks the rows it depends on, checks the actor in the same transaction and writes audit with it.
- Names and descriptions are plain text, validated on the server.
- Hidden and missing projects, SBU groups and grants give identical responses.
- Audit, outbox and logs hold IDs and codes only.

## In scope

1. The seven tables, the audit column and the notice kind, in one generated migration.
2. SBUs, groups, memberships, SBU admin invitations (D1 to D9).
3. Projects, roles, grants and role adjustment (D10 to D22).
4. The permission engine (D21) and the people search (C5).
5. The screens above.
6. Roadmap notes for C3 and C7; ADMIN-001 updated if C8 is approved.

## Out of scope

Work items, restricted items, access requests and live updates (Phase 5); workflows, boards and sprints, including applying templates (Phases 6 to 8); components (Phase 15); archiving, deleting and key changes (Phase 18); the audit viewer (Phase 20); shared permission schemes (12.9).

## Tests

- **Unit:** role defaults and adjustment limits (D17, D18), permission implications, highest role wins, key format and normalizing, sharing limits (D19).
- **Integration:** the engine against every combination of grantee kind, role, adjusted permissions and membership, with overlapping grants; list results always equal single checks for the same data; every command's success, refusal, audit and rollback; 12.8 and group deletion ending access in the same transaction; simultaneous grant and removal, two SBU admins removing each other, joining an SBU group while leaving the SBU; D7 takeover attempts; organization admin without grants sees nothing, and self-granting is audited with notices; people search limits; migration over Phase 3 data.
- **Permission matrix:** every new operation, for organization admin, SBU admin of the owning SBU and of another, owning-SBU member, shared-SBU member (Viewer and Member), group grantee, direct grantee, project Viewer, Member and Administrator, and the Phase 2 actors. Hidden and missing responses compared exactly. Fails if an operation is exported without an entry.
- **Browser:** create an SBU and appoint its admin; the SBU admin invites a member, creates a project and a group; another SBU's member can't see the project, then can after sharing as Viewer; a Member's role is adjusted; removal from the SBU ends access on the next request; a non-admin is refused admin and settings screens; axe on every new screen in both modes and at 320 px.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`
- [ ] Unit and integration tests, in PowerShell, as the runtime role
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed and applied over Phase 3 data
- [ ] Every operation is in the permission matrix and every screen states its access
- [ ] No name, description or token in audit, outbox or logs
- [ ] New theme tokens pass the contrast test; no raw colors
- [ ] No secret in the repository
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Carried over

| Item | Needed for Phase 4? |
|---|---|
| The owner role is a PostgreSQL superuser | No, Phase 22 |
| `db:migrate` and `admin:create` use development dependencies | No, Phase 22 |
| Integration tests leave `auralith_projects_seed_test` | No |
| Is the GitHub repository private? | No, but please confirm when convenient |
| `CLAUDE.md`'s Commands section still says "planned" | No; I can update it in this phase if you like |

## Required Phase Completion Report

`docs/Phase-4-Completion-Report.md`, with the same sections as before.
