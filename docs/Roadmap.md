# Roadmap

**Status: approved by the owner, 2026-12-02.** Each phase gets its own plan in `docs/`, owner approval, a build, a completion report and an owner review before the next begins.

"Port" means the phase adapts proven code from Auralith Knowledge Hub instead of writing it again, as the owner approved (`Project-Decisions.md`).

| Phase | Name | Feature areas |
|---|---|---|
| 0 | Project bootstrap: web process, database, tests and CI running (port) | None |
| 1 | Database foundation: conventions, transactions, errors, outbox, idempotency, audit table, background jobs, seeds, owner and runtime database roles, a minimal organization table (port) | 16.3 (table), README 7.7 |
| 2 | Organization, accounts and sign-in: first admin, invitations, passwords, two-step, SMTP (port) | 16.1 |
| 3 | App shell and look and feel: top bar, sidebar, theme tokens, light and dark modes, shared components, and Phase 2's plain account screens moved onto them | Project decisions |
| 4 | SBUs, groups, projects, project roles and the permission engine (which Phase 2 started with organization permissions), SBU admin invitations | 1.1, 1.2, 1.3 (template stored), 1.4, 12.1 to 12.4, 12.8 |
| 5 | Work items core: types, keys, standard fields, description editor, item screen, list view, history, restricted items, access requests, live updates | 1.3 (item types), 2.1 to 2.5, 2.9, 9.3, 12.5 to 12.7, 4.6 (stream) |
| 6 | Workflows: statuses, categories, transitions, rules, resolutions, workflow editor | 1.3 (workflow), 3 |
| 7 | Boards: Kanban, columns, drag and drop, limits, swimlanes, quick filters | 1.3 (board), 4 |
| 8 | Backlog and sprints | 1.3 (Scrum backlog), 5 |
| 9 | Hierarchy, links and timeline | 2.6, 6 |
| 10 | Custom fields | 7 |
| 11 | Files and attachments: disk and S3 adapters (port) | 10 |
| 12 | Comments, activity and time tracking | 9 |
| 13 | Notifications and watching | 11 |
| 14 | Search, filter language, saved filters, list view, bulk edit | 8 |
| 15 | Releases and components | 1.5, 13 |
| 16 | Reports and dashboards | 14 |
| 17 | Home and profiles | 15 |
| 18 | Moving, cloning, archiving, trash and deleting across projects and SBUs | 1.6, 1.7, 2.7, 2.8, 2.10 |
| 19 | Import and export: CSV | 17.1, 17.2 |
| 20 | Hardening: audit viewer, retention, rate limits, security headers, backups (port) | 16.2, 16.3, 17.3 |
| 21 | Full end-to-end and load validation | Canonical scenario |
| 22 | Installation and release: production Compose, AWS guide, contributor docs, public repository | v1 release |
| 23 | GitHub integration: branches, commits and pull requests linked to work items by key | 19 |

Order from 2026-12-11 (owner's decision): Phase 23 is built next. The rest of Phase 21 (load fix, validation, report) and Phase 22's review and v1 release follow it, so v1 includes Phase 23.

The Later items in `Feature-Walkthrough.md`, including Knowledge Hub integration, SSO, automation rules, public API and webhooks, other code hosts and AI features, have no fixed order.

## Why this order

- Look and feel comes before the main screens (Phase 3), so they are built once. In the Knowledge Hub, look and feel came in Phase 16 and earlier screens had to be redone.
- The permission engine comes before any work item, because every later feature filters through it.
- The live update stream is built with the first item screen, so every later screen (board, backlog, reports) is built and tested with it.
- Project templates (1.3) are chosen and stored when a project is created (Phase 4). Phases 5 to 8 each apply the template to the part they build, for new and existing projects (Phase 4 C3).
- Removal from an SBU ends project access at the next request from Phase 4. Phase 5 also closes the person's open live update streams, as 12.8 asks (Phase 4 C7).
- Workflows come before boards, because board columns are made of statuses and a drag is a transition.
- Restricted items come with the first item screen (Phase 5), so the board, backlog, search, notifications and reports are each built with restrictions in place and join the permission matrix from the start.
- Notifications come right after comments, because mentions and replies are their main source, and before search and reports so access-checked delivery is settled first.
- Moves between projects wait until fields, files, comments, versions and history exist, because a move must carry them all.
