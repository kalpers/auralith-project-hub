# Phase 22: Installation and Release Implementation Plan

**Status: approved as recommended by the owner on 2026-12-10 (C1 to C4, D1 to D18, DCO and the current name included).**

## Purpose

The Roadmap's Phase 22 covers four things that together make the v1 release:

1. a **production Docker Compose** install: TLS, migrations, the database, file storage, backups and upgrades;
2. an **AWS guide** using EC2, RDS and S3, as `Project-Decisions.md` ("Hosting and files") requires;
3. **contributor docs**;
4. a **public repository**, as `Project-Decisions.md` ("Private on GitHub until the first release") and the owner's 2026-12-03 decision require.

No new features for users. Jira import (17.4) is Phase 23.

## Starting state (checked 2026-12-10, recheck before coding)

- `main` is at `0eea81e`. There are uncommitted Phase 21 changes: the outbox claim fix and its test (`dispatch-outbox.ts`, `outbox.test.ts`), plus an edit to `docs/Load-Testing.md`. Phase 21's validation run and completion report are still due; the owner is running them.
- Packaging today is for development only:
  - `docker-compose.yml` runs PostgreSQL 17 on loopback port 5434, plus a test-only S3 gateway;
  - there is no `Dockerfile` and no `.dockerignore`;
  - `next.config.ts` has no `output` setting.
- The web process is `next start -H 127.0.0.1 -p 3200`. `prestart` runs `npm run db:migrate`, which needs `MIGRATION_DATABASE_URL`.
- Migrations run through `drizzle-kit migrate` and then `tsx src/cli/db-roles.ts`. Command-line tools (`admin:create`, `admin:recover`, `db:seed`, `backup*`) run through `tsx`. `drizzle-kit` and `tsx` are both development dependencies.
- Roles:
  - the owner role needs CREATEROLE to set up the runtime role (`src/db/roles.ts`);
  - in the development Compose file, the owner is the container's superuser;
  - `docs/Backups.md` says production owners should not be superusers.
- `db:seed` is safe to run again ("Organization already exists").
- `GET /api/health` reports on the database (200 or 503).
- Settings and behaviour that matter for production:
  - cookies are `Secure` when `APP_BASE_URL` is `https`;
  - `TRUSTED_PROXY_HOPS` exists (Phase 20);
  - ClamAV is optional (`CLAMAV_HOST`);
  - S3 keys may be left empty to use the machine's role;
  - backups need the PostgreSQL 17 client tools.
- CI runs on every push and pull request: audit, lint, typecheck, migrations, unit, integration, build and Playwright. There is no release workflow.
- Repository files:
  - present: `LICENSE` (AGPL-3.0) and `package.json` (`"license": "AGPL-3.0-only"`, `"version": "0.0.0"`, `"private": true`);
  - missing: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` and issue or pull request templates.
- Git history has 46 commits, all by one author using a GitHub noreply address. The checks found two personal or real-world references that should not be published as they are:
  - `src/cli/seed-demo-data.ts` and `src/cli/demo-data/roster.ts` name the owner ("kneale", "like Kneale");
  - the demo people use `@demo.com`, a real, registered domain.
- `README.md` calls the name a "(working name)".

## Port from the Knowledge Hub

Nothing to port. The Knowledge Hub's Roadmap has the same phase (its Phase 19), but it isn't built: it has no production Compose file, Dockerfile or install guide. Everything here is new. Its layout will be easy to copy back to the Knowledge Hub later.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | The Roadmap says each phase gets "an owner review before the next begins". Phase 21 is not yet reviewed: its validation and report are pending tonight. | **Approve this plan now and let coding start. Phase 22 is not reported complete, v1 is not tagged and the repository is not made public until Phase 21 is accepted. Before Phase 22 coding starts, please commit the Phase 21 outbox fix by itself, so the two phases' changes stay apart.** | You asked to move on. Nothing here depends on Phase 21's results, and the release gate still waits for them. |
| C2 | `README.md` 2 and 3 show the browser speaking HTTPS straight to the web process. A production install needs a TLS terminator, and the README forbids new runtime parts "without an approved change". | **Approve [Caddy](https://caddyserver.com) (Apache-2.0) as the bundled reverse proxy for TLS, with automatic certificates. Installers may replace it with their own proxy or an AWS load balancer. Update `README.md` 2, 3 and 11 to match.** | Caddy needs one short config file, renews certificates by itself, and passes server-sent events through without extra settings. It adds no application logic. |
| C3 | `README.md` 3: "Exactly one web process runs." The production stack adds containers that run once and stop: migrations and the admin tools. | **Allowed, because they are the same command-line tools as `npm run db:migrate` and `admin:create`, not a second server. The Compose file never scales `web`, and the guide says why.** | Keeps the single-process rule and its reasons (in-process worker, rate limits, live hub). |
| C4 | `README.md` is the architecture contract and currently documents only local setup. | **Add a short "Installing" section that points to the new guides, and remove "(working name)" if D17 is approved. No other README changes.** | Contract changes are kept to what the release needs. |

## Decisions for the owner

### Production image and Compose

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How is the app packaged? | **A multi-stage `Dockerfile`. The build stage runs `npm ci` and `next build` with `output: "standalone"`, and bundles the command-line tools (`migrate`, `db-roles`, `seed`, `create-admin`, `recover-admin`, `backup`) into plain `.js` files with esbuild, which the build stage already has through `tsx`. The run stage uses `node:26-bookworm-slim` and adds only the PostgreSQL 17 client tools (for backups). It holds the standalone server, the bundled tools and `drizzle/migrations`, runs as a non-root user with a read-only root filesystem, and has a health check that calls `/api/health` with Node's `fetch`. The `.dockerignore` keeps out `.env*`, `.local/`, `.git/` and tests.** | No development tools in production: DEV-001's `drizzle-kit`/esbuild finding stays out of the image, and `npm audit --omit=dev` then truly describes what ships. The image is smaller and starts faster. |
| D2 | How do migrations run in production? | **A new `src/cli/migrate.ts` applies migrations with `drizzle-orm`'s own migrator, which uses the same `drizzle/migrations` journal and history table as `drizzle-kit migrate`, and then sets up the roles. A one-shot `migrate` service runs it, plus `seed`, as the owner. `web` waits for it (`service_completed_successfully`) and gets only `DATABASE_URL`, never the owner's password. `npm run db:migrate` stays unchanged for development. A test checks that both migrators give the same schema.** | The web container never holds the owner's password. Each upgrade migrates first, automatically. |
| D3 | `prestart` runs migrations and needs `MIGRATION_DATABASE_URL` (flagged in Phase 21). Keep it? | **Keep it for installs without Docker (`npm start`), where it is what you asked for. If the owner's URL is missing, it fails with a message that says to set the URL or run migrations separately. The container doesn't use `npm start` (D2).** | Keeps your "migrations always run" choice and closes the gap only where it matters. |
| D4 | Where is the production Compose file, and how is the database included? | **`deploy/compose.yml`, separate from the development `docker-compose.yml`, which stays as it is.**<br>• Services: `proxy` (Caddy), `web`, `migrate`, `tools` (a one-shot service for admin and backup commands), and `postgres` under a `database` profile, so AWS installs using RDS simply leave it out.<br>• PostgreSQL publishes no port. A first-start script makes the owner role a **non-superuser** with CREATEROLE, separate from the container's `postgres` superuser.<br>• `web` publishes no port; only the proxy listens, on 80 and 443.<br>• Logs use the `json-file` driver with rotation.<br>• `restart: unless-stopped` throughout. | One file covers both "everything on one server" and "EC2 plus RDS". It follows `docs/Backups.md`'s advice against a superuser owner. |
| D5 | How are settings and secrets handled? | **`deploy/.env.example` lists only the production settings, with `APP_BASE_URL=https://…`, `TRUSTED_PROXY_HOPS=1` and `FILE_DIRECTORY=/data/files`. The guide uses `openssl rand` to make the three passwords (superuser, owner, runtime) and `APP_SECRET`, and asks for `chmod 600`. No Docker secrets.** | The app reads settings from the environment, in `src/config/` only. `openssl` is on every Linux server. Docker secrets would mean a second way of reading settings. |
| D6 | Where are files stored? | **On one server: a named volume mounted at `/data/files`. On AWS: S3, using the instance role with no keys (D11).** | Matches Phase 11's two adapters. |
| D7 | ClamAV? | **An optional `clamav` profile using the official `clamav/clamav` image. It is off by default because it needs about 3 GB of memory. The guide sets `StreamMaxLength` to the largest allowed upload.** | Phase 11 made scanning optional. It runs as a separate container over the network, so its GPL license doesn't touch the app. |
| D8 | Backups in containers? | **`docker compose run --rm tools backup --to /backups/<date>`, with `/backups` mounted from the host, and the same for `verify` and `restore`. `docs/Backups.md` gets a "With Docker Compose" section and a systemd timer example. On AWS, RDS automated snapshots and S3 versioning add to this but don't replace it, because only the app's backup keeps the database and files consistent with each other.** | Reuses Phase 20's tested backup code. The image has the matching `pg_dump` 17. |
| D9 | Upgrades? | **New `docs/Upgrading.md`: back up, pull or build the new version, then `docker compose up -d` (migrations run first, D2). A downgrade is a restore of the earlier backup, as `Backups.md` already describes.** | Simple and safe. Migrations only go forward. |
| D10 | How do installers get the image? | **A release workflow publishes `ghcr.io/kalpers/auralith-project-hub:<version>` and `:latest` for `linux/amd64` and `linux/arm64` when a `v*` tag is pushed, after the full CI passes. Installers can also build from source with `docker compose build`. The workflow is written in this phase but first runs when you tag v1.0.0 (D16).** | Building Next.js needs more memory than a small server has. arm64 lets AWS installs use the cheaper Graviton instances. GitHub's image registry is free for public repositories. |

### AWS guide

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D11 | What does `docs/Install-AWS.md` set up? | **A single EC2 instance (`t4g.medium`, Amazon Linux 2023, arm64) running the Compose stack without the `database` profile, plus:**<br>• RDS PostgreSQL 17 (`db.t4g.small`, private subnet, encrypted, automated backups);<br>• an S3 bucket with public access blocked, server-side encryption and versioning;<br>• an IAM instance role limited to that bucket;<br>• an Elastic IP with DNS, and Caddy for TLS (an ALB with ACM described as an alternative);<br>• security groups allowing only 80 and 443 in, with RDS reachable only from the instance;<br>• no SSH, using SSM Session Manager instead;<br>• SES for email, as an option.<br>**Steps use the AWS console with matching AWS CLI commands. No Terraform or CloudFormation in v1.** | Fits 10 to 100 users at the lowest cost. Infrastructure as code would be one more thing to maintain, and it can come later. |
| D12 | How is the AWS guide tested? | **I test everything I can locally: the full production stack on this machine, with an RDS-like setup (the `database` profile off, a separate PostgreSQL where the owner isn't a superuser) and S3 through the existing test gateway. The real AWS walk-through is done once before tagging v1, by you or by me if you allow it, in your AWS account. It costs a few dollars and everything is torn down afterwards. The report records which steps were tested where.** | It needs a paid account and real resources, which are your decision. |

### Contributor docs and public repository

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | Which contributor files? | **These files:**<br>• `CONTRIBUTING.md`: setup, tests, the rules from `CLAUDE.md` written for people, pull request checklist, migrations, and the AGPL-compatible license rule;<br>• `SECURITY.md`: report privately through GitHub's private vulnerability reporting; supported versions;<br>• `CODE_OF_CONDUCT.md`: Contributor Covenant 2.1, with its required attribution;<br>• `CHANGELOG.md`;<br>• issue templates (bug, feature) and a pull request template.<br>**Contributions are signed off under the Developer Certificate of Origin (`git commit -s`), checked in CI.** | Standard, light files. With DCO, contributors keep their copyright. **If you might want to sell the product under another license later, choose a CLA instead:** under DCO plus AGPL, you can't relicense other people's contributions. |
| D14 | What is checked before the repository goes public? | **A pre-publication review, recorded in the report:**<br>• a secrets scan of the **whole git history** with gitleaks (MIT), run once through Docker, plus `.env`/key file checks;<br>• replacing the owner's name in the demo data with a neutral key ("admin");<br>• changing `@demo.com` to `@example.com`, a domain reserved for examples;<br>• a check for third-party branding;<br>• a license check of every production dependency against an allowlist of AGPL-compatible licenses. The check is a small script added to CI, and it also writes `THIRD-PARTY-NOTICES.md`, which goes into the image. | Publishing a history is permanent: forks and caches keep it. The image distributes the dependencies, so the notices must ship with it. The license script enforces a `CLAUDE.md` rule that is otherwise only checked by hand. |
| D15 | Who makes the repository public, and with which settings? | **You do, from a checklist in the completion report, after you accept Phase 22 and Phase 21:**<br>• protect `main` (pull requests and passing CI);<br>• turn on private vulnerability reporting, Dependabot alerts and secret scanning;<br>• set the description and topics.<br>**I don't change repository settings.** | It is your account and can't be undone. |
| D16 | Version and tag? | **`package.json` becomes `1.0.0`. `CHANGELOG.md` gets a v1.0.0 entry summarising Phases 0 to 22. You tag `v1.0.0` after accepting the phase, which triggers the image release (D10). `"private": true` stays, so nothing goes to npm.** | One version for the app, the image and backups (whose manifests already record the version). |
| D17 | Product name? | **Keep "Auralith Project Hub" and remove "(working name)" from `README.md`. Checking trademarks is your call.** | A public release fixes the name in image names, URLs and docs. `src/config/product.ts` already keeps it in one place. |

### Validation

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D18 | How is the production stack tested? | **A new CI job, `production-stack`, runs on every push:**<br>1. builds the image;<br>2. starts `deploy/compose.yml` with the `database` profile, and Caddy using its own internal certificate authority on a test host name;<br>3. checks that `migrate` ran and that `web` is healthy through the proxy over HTTPS;<br>4. creates the admin with `tools`;<br>5. runs a short new Playwright spec, `tests/release/production-stack.spec.ts`, against it: sign in over HTTPS with `Secure` cookies, create a project and an item, upload and download a file, and see a live update in a second browser;<br>6. takes a backup with `tools`, restores it into a fresh stack, and checks the item and the file.<br>**The phase also runs the full usual checks: lint, typecheck, unit, integration, Playwright, build and `npm audit --omit=dev`, plus a `docker scout` or Trivy scan of the image (both free), reported but not failing the build.** | It proves the image, the proxy, the migrations, cookies over HTTPS, the live stream through the proxy, file storage and backups work together, which no current test covers. |

## Out of scope

Jira import (Phase 23), SSO, Kubernetes or Helm, infrastructure as code, high availability or more than one web process, and installers for anything but Docker Compose. Bare-metal `npm start` installs are described briefly, not tested beyond what CI already does.

## Work, in order (after approval)

1. Pre-publication fixes: the demo names and domain, gitleaks over the history, and the license script with `THIRD-PARTY-NOTICES.md` (D14).
2. `src/cli/migrate.ts` with its test, the `prestart` message (D2, D3), and `next.config.ts` `output: "standalone"`, checked against the existing browser tests.
3. `Dockerfile`, `.dockerignore`, `deploy/compose.yml`, `deploy/Caddyfile`, the PostgreSQL first-start script and `deploy/.env.example` (D1, D4 to D7).
4. The `production-stack` CI job and spec (D18), and the release workflow (D10).
5. Docs:
   - `docs/Install-Docker.md`;
   - `docs/Install-AWS.md`;
   - `docs/Upgrading.md`;
   - the Compose section in `Backups.md`;
   - `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` and the GitHub templates;
   - the `README.md` changes (C2, C4, D17).
6. Version 1.0.0, the full validation, and `docs/Phase-22-Completion-Report.md`, with the repository settings checklist and the AWS walk-through status. Then stop for review.

## Validation checklist

- `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:integration`, `npm run test:e2e`, `npm run build` and `npm audit --omit=dev`, run in PowerShell.
- The `production-stack` job passes locally and in CI.
- Gitleaks over the full history finds nothing, or each finding is explained.
- The license check passes, and `THIRD-PARTY-NOTICES.md` is current.
- The image scan results are recorded.
- The AWS walk-through status is recorded (D12).
