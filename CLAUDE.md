# Auralith Project Hub

Self-hosted, open source work tracking with Jira-like features. Sister product of Auralith Knowledge Hub (`../auralith-knowledge-hub`). `README.md` is the architecture contract, `docs/Feature-Walkthrough.md` holds approved features and `docs/Roadmap.md` the phases. Read the relevant parts of all three before working.

**Planning stage:** the documents above are drafts awaiting owner approval. Build nothing until `docs/Phase-0-Implementation-Plan.md` is approved.

## Working protocol
1. Work on the requested phase only. Build nothing from later phases, including placeholder tables.
2. A phase starts with a plan in `docs/Phase-N-*.md` with a decision table (D1, D2...), a recommendation and a reason for each. Wait for owner approval before coding.
3. Inspect existing code, tests and migrations first. Match existing patterns.
4. When porting from the Knowledge Hub, copy only what the phase needs, rename to this product, and retest here. Never import from the other repository.
5. If a plan conflicts with `README.md` or an approved feature, stop and explain before changing anything.
6. Add unit tests for rules, integration tests on real PostgreSQL, and Playwright tests for workflows.
7. Before declaring done, run lint, typecheck, unit, integration, browser tests, build and `npm audit --omit=dev`. Report real results.
8. Finish with `docs/Phase-N-Completion-Report.md` and stop for owner review.
9. Run tests in PowerShell. Git Bash's lowercase drive path broke Vitest in an earlier project.

## Rules
- Authorize every protected request on the server through the `permissions` module. Check permissions, never role names.
- Every new read path (list, board, backlog, search, filter, count, report, gadget, notification, live event, export, file) filters by what the reader can view, and joins the permission matrix test.
- Hidden and missing work items give the same response.
- Organization admins get no automatic project access.
- Live events carry IDs only, are sent after commit, and recheck access before delivery.
- Every status change goes through the transition command and the workflow's rules.
- History, work logs and audit rows are append-only.
- No raw HTML or scripts in content. Validate content on the server.
- The filter language compiles to parameterized SQL. User text never becomes SQL.
- Multi-step changes run in one transaction, with no network calls inside. Notifications and email go through the outbox. Work on more than a few hundred items runs as a batched background job.
- React components never touch Drizzle. Route handlers stay thin. `process.env` is read only in `src/config/`.
- New screens use the shared components and theme tokens from Phase 3, never raw colors.
- Generated, reviewed migrations only, using `drizzle-kit generate --custom` for SQL Drizzle can't express. Never edit an applied migration or use schema push.
- Use only free packages with licenses compatible with AGPL-3.0. No paid Tiptap extensions.
- Original design and text. No Atlassian branding, icons, colors or copy.
- Never log or audit passwords, tokens, secrets, descriptions or comments. Never commit secrets.
- Accepted risks need owner approval before being recorded in `docs/accepted-risks.md`. No `npm audit fix --force`.

## Conventions
Files `kebab-case.ts`, types `PascalCase`, functions `camelCase`, database `snake_case`, permissions `domain.action`, events `domain.event-name`. UUID keys, `TIMESTAMPTZ` instants.

## Commands
Set up in Phase 0. Planned: web on 3200 and PostgreSQL on 5434, so the Knowledge Hub (3100, 3101, 5433) can run alongside.
