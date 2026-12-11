# Phase 23: GitHub Integration Implementation Plan

**Status: approved by the owner on 2026-12-11. C2 to C5 and D1 to D32 as recommended. C1 changed: Phase 23 starts now, and the rest of Phase 21 (load fix, validation, report) and Phase 22's review and release come after it.**

## Purpose

Let a project follow what happens in GitHub. Branches, commits and pull requests that name a work item key (such as `WEB-123`) show on that item's screen, kept up to date as GitHub changes.

This is the "code host integration" Later item in Feature Walkthrough area 18 (18.2: "Links to commits and pull requests in a code host come later"). The Roadmap says Later items have no fixed order. The owner asked for it on 2026-12-11. Jira import was dropped on 2026-12-10, so this becomes Phase 23.

## Starting state (checked 2026-12-11, recheck before coding)

- `main` is at `8660210`. Uncommitted: the Phase 21 JIT fix in `src/db/index.ts` and its test in `tests/integration/database/database-connection.test.ts`.
- Phase 21 is on hold: the full load run fails every latency target. Phase 22 is built and awaiting owner review. v1 is not tagged.
- No code mentions GitHub or any code host. The Knowledge Hub has no such feature, so there is nothing to port.
- Building blocks this phase reuses:
  - settings read and validated only in `src/config/env.ts`; email is off when `SMTP_HOST` is empty;
  - the background job runner (`src/infrastructure/jobs`), which runs inside the web process;
  - the outbox and live update hub;
  - per-address rate limits in `src/proxy.ts`, which skip only `/api/health`;
  - item key history (`item_key_history`, `project_key_history`), so old keys still resolve after a move or rename;
  - the permission matrix in `tests/integration/permissions`;
  - the Phase 18 purge functions for deleted items.
- Project permissions today: `project.browse`, `items.*`, `sprints.manage`, `releases.manage`, `project.administer`.

## Port from the Knowledge Hub

Nothing to port. Everything here is new.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | The Roadmap says each phase gets "an owner review before the next begins". Phase 21 is on hold with an uncommitted fix, and Phase 22 is awaiting review. | **Owner's decision (2026-12-11): start Phase 23 now. The rest of Phase 21 and Phase 22's review and release follow it, so v1 includes this integration. The uncommitted Phase 21 JIT fix stays in the working tree untouched and is not part of Phase 23's changes.** (Recommended was: wait for the JIT fix commit and the Phase 22 review, and ship after v1.) | The owner's call. |
| C2 | `README.md` 1: "Every page, file and API needs sign-in, except sign-in itself, invitation, password reset and the health check." GitHub cannot sign in, so a webhook receiver needs an exception. | **Add one exception: `POST /api/integrations/github/webhook`, which accepts only requests signed with the webhook secret (HMAC-SHA256, checked before the body is read as JSON). It returns 404 when the integration is off.** The other option is polling only (D4), which needs no exception. | Webhooks give updates in seconds and use none of GitHub's rate limit. A signed request is an authenticated one, just not by a person. |
| C3 | `README.md` 1 lists "public API" as not in v1, and Feature 18.3 says "a public API and webhooks come later, after SSO". | **No conflict in substance: this phase adds one inbound receiver for one provider. It adds no public API and sends no webhooks out. Add a sentence to the README saying so, and leave 18.3 as it is.** | Stops the receiver from being read as the start of the general API. |
| C4 | `README.md` 5 lists the modules. A new one is needed. | **Add a `code-hosts` module, with GitHub as its only adapter.** | The neutral name leaves room for GitLab later without renaming anything. Nothing generic is built for other hosts now. |
| C5 | Feature 18.2 says code host links "come later". The Roadmap has no Phase 23. | **Once this plan is approved, add a Phase 23 row to the Roadmap and a new Feature Walkthrough area 19, "Code host integration", with decisions 19.1 to 19.n written from D1 to D21. Change 18.2 to point to area 19.** | Keeps the feature list as the source for what the product does. |

## Decisions for the owner

### Connecting to GitHub

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | Which code hosts? | **GitHub.com and GitHub Enterprise Server (through an API address setting). Not GitLab or Bitbucket.** | You asked for GitHub. Enterprise Server costs one setting. |
| D2 | How does the app sign in to GitHub? | **A GitHub App that each installation creates for itself, following the setup guide (D31). It asks for read-only access: Metadata, Contents and Pull requests. It subscribes to `push`, `create`, `delete`, `pull_request`, `installation`, `installation_repositories` and `repository`.** Other options: a personal access token, which is tied to one person and usually broader, or an OAuth app, which acts as a user. | An App is owned by the GitHub organization, not a person. It asks for the least access, has its own webhooks, and gets short-lived tokens. |
| D3 | Where do the App ID, private key and webhook secret live? | **In the environment, read in `src/config/`: `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE` (a path to the PEM file), `GITHUB_WEBHOOK_SECRET` and `GITHUB_API_URL` (default `https://api.github.com`). The integration is off when `GITHUB_APP_ID` is empty. The three must be set together, or startup fails with a clear message.** Other option: an admin screen that stores them encrypted with `APP_SECRET`. | Same as SMTP. Secrets stay out of the database and its backups, and no screen ever handles a private key. |
| D4 | How do updates arrive? | **Webhooks (C2). The receiver checks the signature, ignores repeated delivery IDs, keeps only the fields this phase needs (D11) from the body, saves them in a `code_host_deliveries` table, and replies 202. A background job then links them to items. Installs that GitHub can't reach (behind a firewall) can't use the integration in this phase; the guide says so.** Other option: polling only, every few minutes, with no inbound path. | Fast and simple. The reply never waits on linking. The raw body, which holds email addresses, is never stored. |
| D5 | What about history from before a repository was connected, and missed deliveries? | **Connecting a repository queues a catch-up job. It reads all branches, pull requests updated in the last 90 days, and default-branch commits from the last 90 days. A "Sync again" button (D25) runs the same job, at most once every 10 minutes per repository. There is no periodic polling.** | Covers the starting state and any outage, without a steady load on GitHub's rate limit. |
| D6 | Who connects repositories to projects? | **A new organization permission, `code-hosts.manage`, held by organization admins. They see the App's installations and repositories and connect each repository to one or more projects. Project admins see the connected repositories on a read-only settings page.** | Whoever controls the GitHub App controls which code becomes visible. If project admins could connect any repository the App can read, they could show another team's commit messages to their project. Connecting needs no access to items, so the rule that admins get no automatic project access still holds. |
| D7 | Can one repository serve several projects, and one project use several repositories? | **Yes, both. A key links only to items in projects connected to that repository.** | Monorepos and multi-repository projects are both common. |

### Linking changes to items

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D8 | Where does the app look for keys? | **Branch names, commit messages and pull request titles. A pull request is also linked to the items its head branch names. Not pull request descriptions. Matching ignores case, needs word boundaries (`web-123` in `feature/web-123-login` matches) and takes at most 20 keys per commit or pull request.** | Same places teams already put keys. Descriptions often list related items and would add noise. |
| D9 | What if a key is old (moved item, renamed project)? | **Resolve it through the key history tables, as the item address does. Links are stored by item ID, so they stay when the item moves again, even to a project the repository isn't connected to.** | A link records what happened in the code, so it shouldn't vanish when the item moves. |
| D10 | What if the key names a missing item, an item in an unconnected project, or a restricted item? | **Missing or unconnected: ignored, silently. Restricted: linked, and only people who can view the item see the link (D14).** | Access is decided when the link is read, as with everything else. Ignoring unknowns means a mistyped key leaks nothing. |
| D11 | What is stored? | **Repository: installation ID, GitHub repository ID, full name, default branch, web address, connected projects.<br>Branch: name and head commit.<br>Commit: SHA, message (first 1,000 characters), author name and GitHub login, time, web address.<br>Pull request: number, title, state (open, draft, merged, closed), head and base branches, author login, updated time, web address.<br>Link tables from each to items.<br>No email addresses, no code and no diffs.** | Enough for the item panel, with as little personal data as possible. |
| D12 | How is GitHub text shown? | **As plain, escaped text. Commit messages and titles aren't rendered as Markdown. Links go only to the stored GitHub web address, which must sit under the configured GitHub web host, and open in a new tab with `rel="noopener noreferrer"`.** | Matches "no raw HTML". Only trusted link targets can appear. |
| D13 | How long is it kept? | **While the repository is connected and the linked item exists. Deleting a branch on GitHub removes the branch row. Commits and pull requests stay. Disconnecting a repository queues a batched job that deletes everything stored for it in that project. Purging an item deletes its links (the Phase 18 purge functions are extended). Delivery rows are deleted after 30 days, as part of the existing retention job.** | The data mirrors GitHub. It isn't history, so it isn't append-only. |

### What people see

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D14 | Who sees an item's GitHub activity? | **Anyone who can view the item. No new project permission.** Other option: a `development.view` permission that admins can turn off for viewers. | The repository connection (D6) is the real gate. A new permission would add a matrix row to every read path for little gain at 10 to 100 users. |
| D15 | Where does it appear? | **A "Development" panel on the item screen: pull requests (with state), branches, and the 20 latest commits, with "Show more". Empty when nothing is linked; not shown at all for projects with no connected repository.** | One place, one new read path. |
| D16 | Help for naming branches? | **The panel offers a copyable branch name (`WEB-123-short-title`) and a reminder to put the key in commit messages. The app never creates branches on GitHub.** | Keeps the App read-only (D2). |
| D17 | Board cards, list columns, filter language, reports? | **Not in this phase.** | Each is a new read path and a load-test concern while Phase 21 is still on hold. They can come later from the stored data. |
| D18 | Should merges or commit messages move items (for example `#done`)? | **No.** | Every status change goes through the transition command as a person. GitHub users aren't mapped to accounts (D19). This belongs with automation rules (Later). |
| D19 | Should GitHub users be matched to accounts? | **No. Show the GitHub login and name only.** | Matching by email would need email addresses (D11) and could pin someone else's commit on a person. |
| D20 | History, notifications, live updates? | **No item history rows and no notifications. After each delivery or catch-up batch commits, a `code-hosts.item-changed` live event with the item ID goes to people viewing the item, with access rechecked. The panel refetches through the normal read path.** | History records changes people make to fields. Notifying watchers about every commit would be noise. A live panel matches the rest of the item screen. |
| D21 | Do commit messages join item search? | **No.** | Keeps search about the items themselves. |

### Running it

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D22 | How are GitHub API calls made? | **Only in background jobs, outside transactions, with plain `fetch`: a 10-second timeout, retries with backoff through the job runner, and respect for GitHub's rate limit headers. The App's token is signed with `node:crypto` (RS256). Installation tokens are cached in memory for under an hour and are never stored or logged. No Octokit.** | No network inside transactions. No new package for a handful of endpoints. |
| D23 | Rate limits and abuse on the receiver? | **The per-address limit in `src/proxy.ts` skips the receiver path, which gets its own limit (600 a minute in total) checked before the signature. Bodies over 5 MB get 413. A bad signature gets 401 with nothing stored, and is logged without the body.** | GitHub sends from many shared addresses. The signature check is cheap, but a cap still protects the database. |
| D24 | Large pushes? | **When a push body says commits were left out, or one push has more than 2,048 commits, the job fetches the rest through the compare API, up to 10,000 commits, in batches.** | Follows the "batched job for large work" rule. |
| D25 | Screens? | **Organization admin > Integrations > GitHub: whether the integration is on (from settings), installations and their repositories, connect and disconnect projects, last delivery time, recent failure counts (no bodies), and "Sync again". Project settings > Development: a read-only list of connected repositories and their last sync time.** All built from the Phase 3 shared components and theme tokens. | Admins can see whether it works without reading logs. |
| D26 | Audit? | **Connect and disconnect, "Sync again", and installation added or removed (as a system actor). Never secrets, tokens, commit messages or titles.** | Matches Rule 9. |
| D27 | What if the settings are removed later? | **The receiver returns 404, jobs stop, and stored links still show with a note: "The GitHub connection is off."** | Turning it off doesn't lose data. |
| D28 | Force pushes and deleted branches? | **Branch rows follow the latest head. Commits already linked stay.** | They did happen, and the links still work on GitHub until GitHub deletes the commit. |
| D29 | Database changes? | **One generated migration with new tables (`code_host_repositories`, `code_host_repository_projects`, `code_host_branches`, `code_host_commits`, `code_host_pull_requests`, three link tables, `code_host_deliveries`), plus a custom migration that extends the purge functions. New job kinds: `code-hosts.process-delivery`, `code-hosts.catch-up`, `code-hosts.disconnect`.** | Follows the migration rules. |

### Testing and docs

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D30 | How is it tested without GitHub? | **Unit: key extraction, signature checks, token signing, body parsing, link-target checks.<br>Integration (real PostgreSQL): a fake GitHub HTTP server on a spare port (7073; Phase 11's S3 gateway uses 7072) answers the API. Tests cover delivery, repeated deliveries, catch-up, compare, disconnect cleanup, purge, and the permission matrix: the Development panel, the live event, and both settings pages, with restricted items and people from other SBUs.<br>Browser: an admin connects a repository against the fake server; a test posts a signed push; the item panel shows the commit live; a second person without access sees nothing.<br>CI never calls the real GitHub. You can optionally try it once against a real test organization.** | Covers every rule without depending on the network. |
| D31 | Docs? | **New `docs/GitHub-Integration.md`: create the App, its permissions and events, the webhook address, the settings, and how to check it works. A note in `Install-Docker.md` and `Install-AWS.md` that GitHub must be able to reach the site over HTTPS. `.env.example` and `deploy/.env.example` list the new settings, empty.** | Every install creates its own App (D2), so the guide is essential. |
| D32 | Performance target? | **The Development panel query uses the link tables' item indexes and answers in under 50 ms for an item with 1,000 commits. A delivery with 100 commits is processed in under 2 s.** | The load run isn't fixed yet (Phase 21), so the new read path should add little. |

## Out of scope

GitLab and Bitbucket. Creating branches or pull requests from the app. Moving items from commits or merges. Matching GitHub users to accounts. Board badges, list columns, filter fields and reports on development data. Build and deploy status. Commit messages in search. A public API or outgoing webhooks.

## Validation checklist

Run in PowerShell:

1. `npm run lint`
2. `npm run typecheck`
3. `npm run test:unit`
4. `npm run test:integration` (real PostgreSQL, fake GitHub server, permission matrix)
5. Playwright, in CI mode on the production build
6. `npm run build`
7. `npm audit --omit=dev`
8. Migrations generate cleanly from the schema, and `drizzle-kit check` passes.

Then write `docs/Phase-23-Completion-Report.md` and stop for review.
