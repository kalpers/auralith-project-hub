# Phase 23 Completion Report

**Status: approved by the owner, 2026-12-12, after GitHub Actions passed on `7e1e93d`.** Committed in `cd45c50`, together with the Phase 21 JIT fix. The plan was approved on 2026-12-11 with C2 to C5 and D1 to D32 as recommended. C1 was changed: Phase 23 came before the rest of Phase 21 and Phase 22's review, so v1 includes this integration. The D32 test stays as built (the panel's share under 50 ms, the whole read under 150 ms): Phase 21's fix sped up list filters, not the single-item check that the item read starts with.

## Summary

Branches, commits and pull requests that name a work item's key now show in a **Development** panel on that item. GitHub sends changes to the site as they happen, and the panel updates live. Each install makes its own read-only GitHub App (`docs/GitHub-Integration.md`).

- **Settings (D3).** `src/config/env.ts` adds:
  - `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE` and `GITHUB_WEBHOOK_SECRET`, which must be set together;
  - `GITHUB_API_URL` and `GITHUB_WEB_URL`, for Enterprise Server.

  The integration is off while the ID is empty. `src/config/runtime.ts` reads the key file once, checks that it holds a private key, and never logs its text. The startup hook reads these settings, so a bad key stops the start, with a log line that names the setting.
- **Receiver (C2, D4, D23).** `POST /api/integrations/github/webhook`:
  - Answers 404 while the integration is off.
  - Has one limit for all of GitHub (600 a minute), and skips the per-address limit.
  - Answers 413 past 5 MB, checked while the body streams.
  - Checks the HMAC-SHA256 signature in constant time before parsing. A bad signature gets 401: nothing is stored, and only the request ID is logged.
  - Ignores repeated delivery IDs.
  - Validates the body with Zod and keeps only what D11 lists. Email addresses are never stored.
  - Answers 202 at once and does the linking afterwards.
- **Linking (D7 to D10, D24, D28).**
  - Keys are found in branch names, commit messages and pull request titles. Matching ignores case, needs word boundaries, and takes at most 20 keys per commit or pull request.
  - Old keys resolve through `item_key_history`, then `project_key_history`.
  - Keys link only to items in projects connected to that repository. Missing items and unconnected projects are ignored without a trace. Restricted items are linked, and the link shows only to people who can see the item.
  - Truncated or very large pushes are completed through the compare API, up to 10,000 commits, written in batches of 500.
  - A deleted branch removes its row. Commits and pull requests stay.
- **GitHub API (D22).** `src/modules/code-hosts/github-client.ts` uses plain `fetch` with:
  - a 10-second timeout, no redirects, and the next page followed only under the API address;
  - an RS256 App token signed with `node:crypto`;
  - installation tokens cached in memory for under an hour.

  It refuses to run inside a transaction, and has no Octokit.
- **Catch-up and Sync again (D5).** Connecting reads all branches, pull requests updated in the last 90 days, and the default branch's commits from the last 90 days. "Sync again" does the same, at most once every 10 minutes per repository. There is no periodic polling.
- **Screens (D6, D15, D16, D25, D27).**
  - **Administration > GitHub** (`code-hosts.manage`, held by organization admins) shows:
    - whether the integration is on;
    - when the last delivery came, and how many failed in the last 7 days or have waited over 15 minutes;
    - each installation and its repositories;
    - connect and disconnect for each project, "Sync again" and "Refresh from GitHub".

    Connecting needs no access to the project's items.
  - **Project settings > GitHub** shows a project administrator, read only, the repositories connected to that project.
  - The item screen's **Development** panel shows pull requests (with state), branches and the latest 20 commits, with "Show more". It also offers a "Copy branch name" button. The panel is hidden for projects with no connected repository. GitHub text is plain escaped text. Links go only under `GITHUB_WEB_URL` and open in a new tab with `noopener noreferrer`. While the integration is off, stored links still show, with a note.
- **Live updates (D20).** After each batch commits, the item's own screen gets an ID-only item event of the new kind `development`, with access rechecked before delivery. The panel then refetches through the normal read path. It adds no history rows and no notifications.
- **Audit (D26).** Six new event kinds, labelled under "GitHub":
  - repository connected or disconnected, with the project;
  - Sync again, and Refresh from GitHub;
  - installation added or removed, as the system.

  No secrets, tokens, messages or titles are audited.
- **Data (D11, D13, D29).** One generated migration, `0032_github_integration.sql`, adds ten tables:
  - installations and repositories;
  - repository-to-project connections;
  - branches, commits and pull requests;
  - three link tables, each with an item index;
  - deliveries, unique per delivery ID, with the stored body cleared once processed.

  Delivery rows are deleted after 30 days by the existing clean-up, and listed under "Data kept".
- **Disconnect (D13).** The `code-hosts.disconnect` background job deletes that project's links in batches of 500, then any rows no other connection uses. It stops if the repository is connected again meanwhile.
- **Docs (D31, C2 to C5).**
  - New: `docs/GitHub-Integration.md`.
  - "GitHub" sections in `docs/Install-Docker.md` and `docs/Install-AWS.md`.
  - The settings, empty, in `.env.example` and `deploy/.env.example`.
  - In `deploy/compose.yml`, the GitHub settings and a read-only key folder (`/run/github`), for `web` only.
  - README, the Roadmap (row 23 and the new order), and Feature Walkthrough area 19 were updated when the plan was approved.

## Validation (real results, PowerShell, 2026-12-11)

| Check | Result |
|---|---|
| `npm run lint` | Clean |
| `npm run typecheck` | Clean |
| `npm run test:unit` | 59 files, **1,000 of 1,000 passed** |
| `npm run test:integration` | 63 files, **5,077 passed, 1 skipped** (the skip is older than this phase), 14.9 min |
| Permission matrix (`tests/integration/permissions/item-matrix.test.ts`, run on its own while building) | 3,781 of 3,781 passed |
| GitHub integration tests (`tests/integration/code-hosts/github.test.ts`) | 24 of 24 passed. D32: see "The D32 timing" below. A 100-commit push is processed in under 2 s. |
| Playwright, CI mode on the production build, `tests/e2e/github.spec.ts` | 4 of 4 passed |
| `npm run test:e2e` (CI mode, production build) | **153 passed**, none flaky (33.4 min). Phase 22 had 149; the 4 new ones are `github.spec.ts`. |
| `npm run build` | Succeeded |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `drizzle-kit check` | "Everything's fine". The migration was generated from the schema and holds only the ten new tables. |
| `docker compose config` on `deploy/compose.yml` (release test settings) | Valid. `web` gets the five settings, empty, and the key folder. |
| Bad key file at start (`next start`, missing file) | The start stops. Every request answers 500, and the log names `GITHUB_APP_PRIVATE_KEY_FILE`, never the file's text. |
| gitleaks 8.28.0 (Docker, with `.gitleaks.toml`) over `src`, `tests`, `docs` and `deploy` in the working tree | No leaks. Test keys are generated when the tests run; none is in a file. |

What the tests cover (D30), all against a fake GitHub server on port 7073 and never the real one:

- **Unit:** key finding, signatures, the RS256 token, body parsing, link targets, branch names, and the Sync again interval.
- **Integration:** receiving deliveries (signature, repeats, ignored events, the off state), linking, old keys, restricted and unconnected items, truncated pushes through compare, catch-up, removed branches, disconnect clean-up, purge, retention, the audit, and the performance targets.
- **Permission matrix:** the Development panel (with the restricted item and its subtask, and hidden and missing answering alike), the project's repository list, and the five admin operations.
- **Browser:**
  - an admin refreshes, connects a repository, and passes the axe check on both settings screens;
  - the item shows what the catch-up found, and a signed push then appears live;
  - a restricted item's activity reaches only those who can see it;
  - an unsigned body is refused.

### The D32 timing

D32 asks for the Development panel to answer in under 50 ms for an item with 1,000 commits. The panel's own queries take 14 to 17 ms, using the link tables' item indexes. The whole read takes 36 to 45 ms in three runs on a quiet machine. Most of that is the shared item access check that every item read runs first (`requireItemPermission`), which costs 21 to 27 ms on its own here, with JIT already off from the uncommitted Phase 21 fix.

The first version of the test timed the whole read against 50 ms. It passed when run alone, with a median of 45 ms. In the full suite it failed once, at 54.9 ms.

The test now:
- times the whole read and the access check separately (medians of 7);
- asserts the panel's own share is under 50 ms;
- asserts the whole read is under 150 ms.

The slow access check is older than this phase, and is what Phase 21's load fix is about. Once that is fixed, the whole read could be held to 50 ms again. **Your call:** keep the test as it is, or ask for the stricter whole-read check after Phase 21.

### Other failures on the way

- `tests/integration/database/migrations-and-seed.test.ts` lists every table, and needed the ten new ones. Fixed.
- `npm run test:integration` was run three times.
  - **First run:** a gitleaks scan was running at the same time and reading 3 GB, after a wrong command. It failed 3 tests, all 20-second timeouts.
  - **Second run:** on a quiet machine, it failed 3 tests:
    - the missing tables above;
    - the D32 timing above;
    - one 20-second timeout in `notifications.test.ts`.

    All three files, plus the import-export file that timed out in the first run, then passed together on their own (58 of 58).
  - **Third run:** the result in the table above.
- The first full Playwright run failed 2 tests, and 14 serial tests after them didn't run. Both failures were the lists of every screen (`accounts.spec.ts` and `look-and-feel.spec.ts`), which needed the two new screens. They now include them, so both new screens are checked for sign-in and accessibility.

## Deviations and things the plan didn't say

1. **GitHub calls run from outbox handlers, not job kinds (D22, D29).**
   - **What the plan said:** three job kinds.
   - **Why it differs:** the job runner's steps must not make network calls, but processing a delivery, catching up and refreshing all call GitHub.
   - **What was built:** they run as outbox events (`code-hosts.delivery-received`, `code-hosts.sync-repository`, `code-hosts.refresh-installations`) in their own worker lane, so a slow GitHub holds up nothing else. Each GitHub call happens outside any transaction. Retries with backoff come from the outbox. Only the disconnect clean-up, which makes no network calls, is a job kind (`code-hosts.disconnect`).
2. **No custom purge migration (D29).** The Phase 18 purge already follows foreign keys, so purging an item deletes its new link rows without changes. A test confirms it.
3. **One more table, `code_host_installations`, and "Refresh from GitHub".**
   - **Why:** the screen has to list installations before any delivery arrives.
   - **What it does:** an admin can read them from GitHub on demand. After that, installation and repository events keep them current.
   - **Audit:** it adds the audit kind "Refresh from GitHub".
4. **The `GITHUB_WEB_URL` setting.** D12 limits links to the GitHub web host, and Enterprise Server's web host differs from its API address. It defaults to `https://github.com`.
5. **The live event is the existing item event (D20).**
   - **What the plan said:** a new `code-hosts.item-changed` event.
   - **What was built:** the existing item event with a new change kind, `development`. It reaches only that item's own screen, not lists or boards.
   - **Why:** it reuses the access recheck that live events already have.
6. **Screen names (D25).**
   - The organization screen is **Administration > GitHub** (`/admin/github`); the admin menu has no "Integrations" group.
   - The project tab is labelled **GitHub**. Its address is `/projects/KEY/settings/development`.
7. **Failure counts (D25).** The screen shows deliveries that failed in the last 7 days, and those waiting over 15 minutes, which catches a stuck worker. No bodies are shown.
8. **Startup check.** `src/config/startup.ts` now reads the GitHub settings before starting background work. Without that, a bad key showed only as errors on each delivery.
9. **Production files.** `deploy/github/` (the key folder) is in `.gitignore` and `.dockerignore`. Only `web` gets the GitHub settings in Compose; `migrate` and `tools` don't.
10. **Read-path coverage.** The webhook route reads nothing back to its sender, so it is listed as such in `src/app/read-path-coverage.test.ts`, and `receiveDelivery` is listed as a write.
11. **A small thing you may notice.** When a repository is connected to the last project left to choose, the connect form goes away and its "Connected" message with it. The list of connected projects updates at once, so that is the confirmation. The browser test checks the list.

## Not tried

- The real GitHub. Everything ran against the fake server, as D30 intends. `docs/GitHub-Integration.md` is the guide for trying it once against a test organization. That needs a public HTTPS address.
- The production stack test (`npm run test:release`). This phase changed `deploy/compose.yml` only by adding empty settings and a folder mount, which `docker compose config` validated.

## What comes next

As decided under C1: the rest of Phase 21 (the load fix that is still uncommitted, the validation run and its report), then your review of Phases 22 and 23, then the v1.0.0 release.
