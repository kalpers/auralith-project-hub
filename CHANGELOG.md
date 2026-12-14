# Changelog

Each release, newest first. Versions follow `MAJOR.MINOR.PATCH`. Before upgrading, read the entries since your version and `docs/Upgrading.md`.

## 1.0.0

The first release: self-hosted work tracking for one organization of 10 to 100 people.

### Work tracking

- **Organization and access:** one organization with Strategic Business Units (SBUs), groups, projects and project roles. Permissions are checked on the server for every request; organization admins get no automatic project access, and restricted items are hidden from everyone outside their restriction.
- **Accounts:** a first administrator from the command line, invitations, password resets, optional or required two-step sign-in with recovery codes, and email over SMTP or handed-over links.
- **Work items:** epics, stories, tasks, bugs and subtasks with keys, standard and custom fields, a rich-text description, history, links, watchers and access requests.
- **Workflows:** statuses, categories, transitions with rules, resolutions and a workflow editor.
- **Boards, backlog and sprints:** Kanban and Scrum boards with drag and drop, column limits, swimlanes and quick filters; a ranked backlog; sprint planning, start and completion.
- **Timeline:** epics and items on a timeline, with hierarchy and links.
- **Files:** attachments, pasted images and previews of text, images and PDFs, kept on disk or in S3, with optional ClamAV scanning.
- **Collaboration:** comments with mentions and reactions, activity, time tracking with estimates and work logs, notifications and watching, with email delivery and due-date reminders.
- **Search:** full-text search, a filter language, saved and shared filters, list views and bulk edit.
- **Releases and components**, **reports and dashboards** with gadgets, and a **home page and profiles**.
- **Moving, cloning, archiving, trash and deleting** items and projects across projects and SBUs.
- **CSV import and export.**
- **GitHub integration:** branches, commits and pull requests that name an item's key show in a Development panel on the item, visible only to people who can view it. Read-only, through a GitHub App you create for your own organization, on GitHub.com or GitHub Enterprise Server (`docs/GitHub-Integration.md`).
- Light and dark modes, keyboard use and accessibility checks on every screen.
- Live updates over server-sent events, rechecking each reader's access before anything is sent.

### Running it

- **Docker image** for amd64 and arm64 at `ghcr.io/kalpers/auralith-project-hub`, with a production Compose stack: Caddy for automatic HTTPS, migrations as a one-shot service before each start, PostgreSQL 17 (or your own, such as RDS), files on a volume or in S3, optional ClamAV, and rotated logs (`docs/Install-Docker.md`).
- **AWS guide** for EC2, RDS and S3 (`docs/Install-AWS.md`).
- **Backups** of the database and files together, with verification and restore (`docs/Backups.md`), and **upgrades** (`docs/Upgrading.md`).
- **Hardening:** an audit log viewer, data retention, rate limits, a nonce-based Content Security Policy and other security headers, and separate database roles so the web process can't change the schema or remove audit rows.
- An end-to-end test of the canonical scenario, and a load test for 100 people (`docs/Load-Testing.md`).

### For contributors

- `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue and pull request templates, and Developer Certificate of Origin sign-off checked in CI.
- A license check of every shipped dependency, which writes `THIRD-PARTY-NOTICES.md`.

Not in 1.0: guests, SSO, automation rules, a public API, Jira import and AI features.
