# Auralith Project Hub

Auralith Project Hub is a self-hosted, open source place for teams to plan and track work. Work items live in projects, projects belong to Strategic Business Units (SBUs), and teams move items through workflows on boards, backlogs and sprints. It is built for one organization of 10 to 100 people, and is the sister product of [Auralith Knowledge Hub](https://github.com/kalpers/auralith-knowledge-hub).

## Features

- **Work items:** epics, stories, tasks, bugs and subtasks, with custom fields, links, attachments, comments, time tracking and full history.
- **Boards, backlog and sprints:** Kanban and Scrum boards that update live, a ranked backlog, sprint planning and a timeline.
- **Workflows:** your own statuses and transitions, with rules the server enforces.
- **Search and reports:** full-text search, a filter language, saved filters, bulk edit, reports and shared dashboards.
- **Permissions:** project roles for people, groups and SBUs, plus restricted items that stay hidden everywhere from anyone not allowed to see them.
- **GitHub:** branches, commits and pull requests that name an item's key appear on that item.
- **Running it:** two-step sign-in, an audit log, backups with restore, CSV import and export, and files on disk or in S3.

Version 1 has no guest access, single sign-on, automation rules or public API. [CHANGELOG.md](CHANGELOG.md) has the full list of what is included.

## Get started

| To | Read |
|---|---|
| Install it on a Linux server with Docker Compose | [Installing with Docker Compose](docs/Install-Docker.md) |
| Install it on AWS with EC2, RDS and S3 | [Installing on AWS](docs/Install-AWS.md) |
| Back up or upgrade an installation | [Backups](docs/Backups.md) and [Upgrading](docs/Upgrading.md) |
| Connect GitHub | [GitHub integration](docs/GitHub-Integration.md) |
| Run it on your own computer for development | [Local setup](#11-local-setup) |
| Contribute a change | [Contributing](CONTRIBUTING.md) |
| Report a security problem, privately | [Security](SECURITY.md) |

## License

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). If you change the app and let people use your version over a network, you must offer them its source code. Licenses of the packages it uses are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Architecture contract

The rest of this file is for people working on the code.

**Status: approved by the owner, 2026-12-02.**

This file is the architecture contract. `docs/Feature-Walkthrough.md` holds the features (IDs such as 4.2 refer to it), and `docs/Roadmap.md` holds the phases. If this file conflicts with an approved feature decision, stop and raise it.

## 1. Scope

- One organization per installation, with many SBUs. 10 to 100 users.
- Every page, file and API needs sign-in, except sign-in itself, invitation, password reset, the health check, and the GitHub webhook receiver (`POST /api/integrations/github/webhook`), which accepts only requests signed with the configured webhook secret and answers 404 when the integration is off (Phase 23 C2).
- Original design and text. No Atlassian branding, icons, colors or copy.
- License: AGPL-3.0.
- Not in v1: guests, SSO, automation rules, public API, AI features. Not planned: Jira import, service desk, forms, goals.
- The GitHub integration (Phase 23) adds one inbound receiver for one provider. It is not a public API and sends no webhooks out (Phase 23 C3).

## 2. Technology

| Concern | Choice |
|---|---|
| Web application | Next.js (App Router), React, TypeScript, Tailwind CSS |
| Database | PostgreSQL 17, Drizzle ORM, generated migrations |
| Validation | Zod |
| Authentication | Auth.js Credentials, isolated in the auth module so SSO can be added |
| Rich text | Tiptap open source packages only (MIT), no live co-editing |
| Live updates | Server-sent events from the web process, fed by PostgreSQL `LISTEN/NOTIFY` |
| Search | PostgreSQL full-text search and the filter language compiled to SQL |
| Files | `FileStorageService` with local disk and S3 adapters |
| Tests | Vitest, real PostgreSQL integration tests, Playwright |
| Packaging | npm, a Docker image, Docker Compose |
| TLS in production | Caddy as the bundled reverse proxy, replaceable by your own proxy or a load balancer (Phase 22 C2) |

No Redis, Elasticsearch, message broker, second database or separate API server without an approved change.

## 3. Processes

```text
Browser --HTTPS--> Proxy (Caddy, TLS) --HTTP (pages, actions)--> Web process (Next.js) ------> PostgreSQL
   ^                                                               |   ^                         |
   |                                                               |   +--- LISTEN/NOTIFY -------+
   +------------------- server-sent events, through the proxy -----+
                                                                   +--> FileStorageService (disk or S3)
```

- One repository and one npm package. Exactly one web process runs. The outbox worker and scheduled jobs (reminders, trash purge, bulk jobs) run inside it.
- In production the proxy only ends TLS and passes requests on; it holds no application logic. Migrations and the admin and backup commands run as one-shot containers of the same image, which stop when done; they are the command-line tools, not a second server (Phase 22 C3).
- A change commits, then `NOTIFY` names the project and item. The web process rechecks each listening browser's access before sending it anything. A browser that loses access gets no further events and its stream closes.
- Events carry only IDs and a change type. The browser fetches the new state through the normal, authorized read path.

## 4. Work item model

- **Item:** a row per work item, with a project, a per-project number (`KEY-123`), type, status, and a `version` for optimistic concurrency.
- **Keys:** numbers come from a per-project counter, never reused. A moved item or renamed project keeps its old keys as redirects. Links between items use item IDs; keys are for addresses and display.
- **Fields:** standard fields are columns. Custom field values live in a typed value table, indexed for filtering.
- **History:** every change writes append-only history rows (field, from, to, who, when) in the same transaction.
- **Rank:** backlog and board order use fractional rank keys, so a move rewrites one row.
- **Workflow:** statuses, categories and transitions are data. Every status change goes through one transition command that checks the workflow's rules and the person's permission.
- **Rich text:** descriptions and comments are schema-validated JSON. No raw HTML. The server escapes everything it renders. The schema is versioned and older versions stay readable.

## 5. Modules

`organization`, `auth`, `sbus`, `groups`, `projects`, `permissions`, `work-items`, `workflows`, `fields`, `boards`, `sprints`, `releases`, `comments`, `history`, `time-tracking`, `files`, `search`, `filters`, `notifications`, `reports`, `dashboards`, `home`, `live-updates`, `import-export`, `auditing`, `code-hosts` (GitHub only, Phase 23 C4).

Flow: `UI -> HTTP boundary -> command/query or workflow -> domain service -> repository -> Drizzle -> PostgreSQL`.

`src/workflows/` (the code folder, not item workflows) is for substantial work across modules: transition-item, move-item, complete-sprint, release-version, bulk-edit, import-csv, delete-project, deactivate-user.

## 6. Permissions

Access is decided in one place, the `permissions` module. A user can act on a work item only when all of these hold:

1. The user is active.
2. The project grants the permission, through a role held by the user, a group or an SBU they belong to.
3. If the item, or its parent for a subtask, is restricted, the user is among those allowed to view it.
4. The project is not archived, for any change.

- Grants only add; restrictions only remove. A restriction never gives access beyond the project.
- Organization admins don't get project access automatically. Granting it to themselves is audited.
- Project and SBU admins can't open a restricted item, but can remove the restriction. That is audited and notifies the reporter.
- Lists, boards, backlogs, search, filters, counts, reports, gadgets, release notes, notifications, links, live events, exports and files all filter by what the reader can view.
- A missing item and a hidden item give the same response.
- Permission codes are `domain.action`. Code never checks role names.

## 7. Rules

1. Every protected request is authorized on the server.
2. History, work logs and audit rows are append-only.
3. Important changes run in one transaction. No network calls inside a transaction.
4. Notifications, email and live events go out only after commit. Access is rechecked at delivery.
5. Retryable critical commands (create, transition, move, sprint completion, release, import) take an idempotency key.
6. Contended records use optimistic concurrency (`version`) and return a conflict.
7. Work on more than a few hundred items runs as a batched, resumable background job, one transaction per batch.
8. Files live outside PostgreSQL and `public/`. Every download is authorized.
9. Audit and logs never hold passwords, tokens, secrets, descriptions or comments.
10. Configuration is read and validated only in `src/config/`.
11. The filter language is parsed into a typed tree and compiled to parameterized SQL. User text never becomes SQL.

## 8. Database conventions

- `snake_case` names, UUID primary keys, `TIMESTAMPTZ` for instants.
- `organization_id` on organization-owned tables.
- Constrained strings instead of native enums for lifecycle states.
- Generated, reviewed migrations only, using `drizzle-kit generate --custom` for SQL Drizzle can't express (such as triggers). Applied migrations are never edited.
- Two database roles. The owner holds the schema and runs migrations. The runtime role, used by the web process, seeds and tests, can't change the schema or truncate, and can only read and add audit rows.

## 9. Errors and logging

Structured errors: `{ "error": { "code", "message", "requestId" } }`. No SQL, stack traces or secrets. Logs are JSON lines with a request ID, separate from audit.

## 10. Testing

- **Unit:** permission rules, workflow rules, filter language parsing and compiling, rank keys, key allocation, report calculations.
- **Integration:** real PostgreSQL, including a permission matrix covering every protected read path.
- **Browser:** main workflows, with two browsers on one board seeing each other's moves.
- **Load:** 100 users at once on 100,000 work items.

### Canonical scenario

An SBU admin creates a Scrum project. A lead adds an epic and stories, ranks the backlog, plans a sprint and starts it. Two developers on the board drag cards and each sees the other's moves live; a move the workflow forbids is refused with the reason. A reader in the SBU finds a story with the filter language and comments; the assignee is notified. A bug is restricted to a group, and the reader no longer sees it on the board, in search, a shared dashboard gadget, the burndown count, release notes, notifications or CSV export. A developer loses access mid-sprint; their board stops updating and their next change is refused. The sprint completes, unfinished items return to the backlog, and burndown and velocity show the result. A story moves to a project in another SBU, gets a new key, and its old key redirects. The audit log shows each permission change.

## 11. Local setup

Node 26 and Docker. Copy `.env.example` to `.env`, replace the two placeholder passwords with different random values, and set `APP_SECRET` as it describes. Then:

```text
npm ci
docker compose up -d --wait
npm run db:migrate    # as the owner, then sets up the runtime role
npm run db:seed       # creates the one organization
npm run admin:create -- --email you@example.com --name "Your Name"
npm run dev           # http://127.0.0.1:3200
```

`admin:create` prints a one-time link for setting the first administrator's password. `npm run admin:recover` makes a new one for an existing administrator. Email stays off until the `SMTP_` settings are filled in; administrators then hand links over instead.

Local setup serves plain HTTP on loopback, with no proxy. Production puts Caddy in front for HTTPS (section 12).

## 12. Installing

- `docs/Install-Docker.md`: one server with Docker Compose (`deploy/compose.yml`): the published image or one built from source, Caddy with automatic certificates, migrations before each start, PostgreSQL 17 and files on volumes.
- `docs/Install-AWS.md`: the same stack on EC2, with RDS and S3.
- `docs/Backups.md` and `docs/Upgrading.md`: backups, restores and new versions.
- `CONTRIBUTING.md`: working on the code.
