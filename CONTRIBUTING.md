# Contributing

Thank you for helping with Auralith Project Hub. This guide covers setting up, the rules every change follows, and how to send a pull request. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through [SECURITY.md](SECURITY.md), never a public issue.

## Before you start

- `README.md` is the architecture contract: the technology, processes, permissions and rules. A change that conflicts with it needs an issue and agreement first.
- `docs/Feature-Walkthrough.md` lists the approved features. For a new feature, open an issue to agree on it before writing code.
- Small fixes and documentation improvements are welcome without an issue.

## Setting up

You need Node 26 and Docker. Then follow "Local setup" in `README.md`: copy `.env.example` to `.env`, start PostgreSQL with `docker compose up -d --wait`, then `npm ci`, `npm run db:migrate`, `npm run db:seed`, `npm run admin:create -- ...` and `npm run dev`. The site is at http://127.0.0.1:3200.

`npm run demo:seed` fills a project with sample work, if you want something to look at.

## Tests

| Command | What it runs |
|---|---|
| `npm run lint` and `npm run typecheck` | ESLint and TypeScript |
| `npm run test:unit` | Rules, with no database |
| `npm run test:integration` | Against a real PostgreSQL test database, recreated each run |
| `npm run test:e2e` | Playwright on the real screens |
| `npm run test:release` | The production image and Compose stack, over HTTPS (needs ports 80 and 443) |
| `npm run licenses` | Every shipped dependency's license is allowed; updates `THIRD-PARTY-NOTICES.md` |

Integration and browser tests share the test database, so don't run them at the same time. On Windows, run tests in PowerShell.

Add tests with your change: unit tests for rules, integration tests for anything that touches the database, and a browser test for a new workflow. Every new way of reading data (a list, board, search, report, notification, live event, export or file) must filter by what the reader may see, and joins the permission matrix test in `tests/integration`.

## The rules

These keep the product safe and consistent. A pull request that breaks one will be asked to change.

- **Permissions:** every protected request is authorized on the server through the `permissions` module, by permission, never by role name. Hidden and missing items give the same answer. Organization admins get no automatic project access.
- **Status changes** go through the transition command and the workflow's rules.
- **History, work logs and audit rows** are only ever added to.
- **Content:** no raw HTML or scripts. Validate on the server.
- **Filters:** the filter language compiles to parameterized SQL. User text never becomes SQL.
- **Changes in several steps** run in one transaction with no network calls inside. Email and notifications go through the outbox. Work on more than a few hundred items runs as a batched background job.
- **Live events** carry IDs only, are sent after the commit, and recheck access before delivery.
- **Layers:** React components never use Drizzle. Route handlers stay thin. `process.env` is read only in `src/config/`.
- **Screens** use the shared components and theme tokens, never raw colors.
- **Secrets:** never log or audit passwords, tokens, secrets, descriptions or comments. Never commit secrets.
- **Design:** original design and text, with no other product's branding, icons, colors or copy.

## Database changes

Change the schema in `src/db/schema`, then `npm run db:generate` to make a migration, and read the SQL it wrote. For SQL Drizzle can't express, use `npx drizzle-kit generate --custom`. Never edit a migration that is already on `main`, and never use `drizzle-kit push`.

## Dependencies

Only free packages whose licenses can ship with AGPL-3.0. `npm run licenses` checks them against the list in `src/cli/license-rules.ts` and fails otherwise; adding a license to that list needs the maintainer's agreement. No paid Tiptap extensions. Pin exact versions, as `package.json` does.

## Naming

Files `kebab-case.ts`, types `PascalCase`, functions `camelCase`, database `snake_case`, permissions `domain.action`, events `domain.event-name`. UUID keys and `TIMESTAMPTZ` times.

## Pull requests

1. Fork, and branch from `main`.
2. Keep each pull request to one change. Describe what it does and why, and how you tested it.
3. **Sign off every commit** with `git commit -s`. This adds a `Signed-off-by:` line that certifies the [Developer Certificate of Origin](https://developercertificate.org): that you wrote the change or have the right to submit it under this project's license. CI checks for it. To sign off commits you've already made: `git rebase --signoff main`.
4. CI must pass: lint, types, unit, integration, browser, build, the production stack and the license check.

You keep the copyright in your contributions, which are licensed to everyone under AGPL-3.0, like the rest of the project.
