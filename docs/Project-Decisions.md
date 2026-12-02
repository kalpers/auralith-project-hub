# Project Decisions

Decisions made before Phase 0. `README.md` becomes the source of truth once it is drafted and approved.

**Status: draft for owner review, 2026-12-02.** Items under "Decided" come from the owner's request. Items under "Assumed" carry over from Auralith Knowledge Hub and stand unless the owner objects. Items under "Open" need an answer before Phase 0.

## Decided

| Topic | Decision |
|---|---|
| Product | Open source, self-hosted work tracking with Jira-like features and workflows: projects, work items, workflows, boards, sprints and reports. |
| Family | A sister product to Auralith Knowledge Hub (the Confluence-like product), built the same way. |
| Process | Same as Auralith Knowledge Hub: a plan per phase in `docs/`, owner approval, build, completion report, owner review. |

## Assumed

Carried over from Auralith Knowledge Hub.

| Topic | Assumption |
|---|---|
| Scale | 10 to 100 users, one installation. |
| Organization | One organization with separate Strategic Business Units (SBUs). Projects belong to one SBU. People can belong to several. |
| SBUs | SBU admins manage their own projects and members. Projects are private to their SBU by default and can be shared with other SBUs. Search, boards, reports and links never reveal work items a user can't see. |
| Organization admins | Don't see every SBU's work automatically. They can grant themselves access, and that is audited. |
| Sign-in | Username and password with optional two-step sign-in; SSO possible later. |
| Access | No guests or anonymous access. |
| Hosting and files | Local now. Installable on AWS (EC2, RDS, S3), with files in S3. |
| License | AGPL-3.0. |
| Stack | Next.js modular monolith, TypeScript, Tailwind, PostgreSQL 17, Drizzle, Zod, Auth.js, Vitest, Playwright, Docker Compose, npm, Node 26. |
| Design | Original design; no Atlassian branding, icons, colors or text. Light and dark modes. |
| Repository | Private on GitHub until the first release. |

## New for this product

Proposed. Each needs the owner's agreement.

| Topic | Proposal | Reason |
|---|---|---|
| Processes | **One web process**, plus the in-process outbox worker as in the Knowledge Hub. No live-editing server. | Work items aren't edited by several people at once the way pages are. Field edits use optimistic concurrency and report a conflict. |
| Live updates | Boards, backlogs and open work items update live through **server-sent events** from the web process, fed by PostgreSQL `LISTEN/NOTIFY`. | Two people moving cards on one board must see each other's moves. Needs no Redis or extra process. |
| Description editor | Tiptap free core for descriptions and comments, without live co-editing. | Same editor family as the Knowledge Hub, so pasted content and skills carry over. |
| Reuse | **Copy proven code from Auralith Knowledge Hub** (configuration, database layer, outbox, idempotency, audit, accounts, two-step sign-in, SBUs, groups, files, backups), reviewed and adapted in the phase that needs it. No shared package in v1. | Same owner and license. Phases 0 to 3 shrink to adapting and retesting instead of rewriting. A shared package can come later, once both products are stable. |
| Ordering | Backlog and board order uses fractional rank keys, so a move rewrites one row. | Reordering thousands of items must not rewrite them all. |
| Bulk work | Any change to more than a few hundred items (bulk edit, project move, import) runs as a batched background job from the start. | The Knowledge Hub's load test found one-transaction bulk copies took minutes and slowed everyone else. |
| Look and feel | The app shell, theme tokens and shared components come in an early phase, before the main screens. | In the Knowledge Hub, screens built before Phase 16 had to be rebuilt to look right. |
| Knowledge Hub link | v1: a Knowledge Hub page address in a work item shows as a plain link. Later: shared sign-in and link previews that check the reader's access in both products. | The products install separately with separate accounts in v1. |

## Open

- **Product name.** The request says "Aura Project Hub"; the folder is `auralith-project-hub`; the sister product is "Auralith Knowledge Hub". Recommendation: **Auralith Project Hub**, short name **Auralith Projects**. Settle it, and the internal name used for the database, roles, cookies and containers, before Phase 0: the Knowledge Hub's late rename left internal names behind and needed a fresh database.
- **Feature scope.** The 18 areas of `Feature-Walkthrough.md` each need approval, as recommended or changed.
- **Reuse.** Confirm copying code from the Knowledge Hub (above), rather than writing everything again.
