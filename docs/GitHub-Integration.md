# GitHub integration

Branches, commits and pull requests that name a work item's key show in a **Development** panel on that item. Name the key anywhere in a branch name, commit message or pull request title, such as `WEB-123-login-page` or `Fix sign in (WEB-123)`. Everyone who can view the item can see them. Nobody else can, whatever the repository.

The app only reads from GitHub. It never creates branches or comments, never changes code, and never moves an item when a pull request merges.

Each install makes its own GitHub App, owned by your GitHub organization. GitHub.com and GitHub Enterprise Server both work.

## What you need

- The site's `APP_BASE_URL` on HTTPS, with a certificate GitHub trusts, and reachable from the internet (or from your Enterprise Server). GitHub sends changes to the site as they happen. An install that GitHub can't reach can't use this integration.
- Owner rights on the GitHub organization, or the account, whose repositories you want to follow.

## 1. Create the GitHub App

On GitHub, go to the organization's **Settings > Developer settings > GitHub Apps > New GitHub App**.

| Field | Value |
|---|---|
| GitHub App name | Any free name, such as `Acme work tracking` |
| Homepage URL | Your `APP_BASE_URL` |
| Callback URL, Setup URL | Leave empty |
| Webhook: Active | On |
| Webhook URL | `APP_BASE_URL` followed by `/api/integrations/github/webhook`, such as `https://projects.example.com/api/integrations/github/webhook` |
| Webhook secret | A long random value: `openssl rand -hex 32`. Keep it for step 2. |
| SSL verification | Enabled |

**Repository permissions**, all **Read-only**:

- Contents
- Metadata (GitHub sets it)
- Pull requests

Leave everything else, including organization and account permissions, at **No access**.

**Subscribe to events**:

- Create
- Delete
- Pull request
- Push
- Repository

GitHub always sends installation events to an App, so they need no box.

**Where can this GitHub App be installed?** Choose **Only on this account**.

Choose **Create GitHub App**. On the App's page:

1. Note the **App ID**.
2. Under **Private keys**, choose **Generate a private key**. Your browser downloads a `.pem` file. It is the only copy: keep it like a password.

## 2. Settings

| Setting | Value |
|---|---|
| `GITHUB_APP_ID` | The App ID, digits only |
| `GITHUB_APP_PRIVATE_KEY_FILE` | Where the `.pem` file is, as the web process sees it |
| `GITHUB_WEBHOOK_SECRET` | The webhook secret from step 1, at least 20 characters |
| `GITHUB_API_URL` | Empty for GitHub.com. For Enterprise Server, such as `https://github.example.com/api/v3` |
| `GITHUB_WEB_URL` | Empty for GitHub.com. For Enterprise Server, such as `https://github.example.com` |

The integration is off while `GITHUB_APP_ID` is empty. Set the first three together. The key file must be readable by the web process. If one of the three is missing, or the key file can't be read or doesn't hold a private key, the site doesn't start: every page answers with an error, and the log names the setting to fix.

With Docker Compose, put the key in the `github` folder beside `compose.yml` and set `GITHUB_APP_PRIVATE_KEY_FILE=/run/github/app.pem`, as "GitHub" in `docs/Install-Docker.md` shows. Then restart:

```
docker compose up -d --wait
```

## 3. Install the App

On the App's page, choose **Install App**, then your organization. Choose **Only select repositories** and pick the ones you want, or **All repositories**. You can change this later from the organization's **Settings > GitHub Apps**.

## 4. Connect repositories to projects

In the site, open **Administration > GitHub**, as an organization admin.

1. Choose **Refresh from GitHub**. The installation and its repositories appear within a few seconds; reload the page to see them. After this, installs and repository changes on GitHub arrive by themselves.
2. For each repository, choose a project and **Connect to project**. A repository can feed several projects, and a project can have several repositories. A key links only to items in the projects that repository is connected to.

Connecting reads the repository's recent past: all branches, pull requests updated in the last 90 days, and the default branch's commits from the last 90 days. After that, changes arrive as they happen.

Connecting gives you no access to the project's items. Project admins see their project's repositories under **Project settings > GitHub**, read only.

## 5. Check it works

- On the App's page on GitHub, **Advanced > Recent deliveries** lists what GitHub sent. The site answers **202** to a change it will read, and **200** to one it doesn't need, such as the first `ping`.
- On **Administration > GitHub**, **Last received** shows the last delivery's time. **Failed in the last 7 days** and **Waiting over 15 minutes** should stay at 0.
- Push a branch named after an item, such as `WEB-1-try-it`. The branch appears in the item's Development panel within seconds, without a reload.

If an answer on GitHub is:

| Answer | Meaning |
|---|---|
| 401 | The webhook secret on GitHub and `GITHUB_WEBHOOK_SECRET` differ. Nothing was stored. |
| 404 | The integration is off: `GITHUB_APP_ID` is empty, or the site wasn't restarted. |
| 413 | The delivery was over 5 MB. Choose **Sync again** for that repository. |
| 429 | Over 600 deliveries a minute. GitHub doesn't resend these by itself: choose **Redeliver** on GitHub, or **Sync again**. |
| No answer | GitHub can't reach the site. Check the address, the certificate and the firewall. |

If something was missed, such as while the site was down, choose **Sync again** for the repository. It reads the same 90 days as connecting, at most once every 10 minutes per repository. There is no regular polling.

## What is kept

- Repositories: name, default branch, web address and which projects they feed.
- Branches: name and latest commit.
- Commits: SHA, the message's first 1,000 characters, author name and GitHub login, time and web address. Only commits that name a key are kept.
- Pull requests: number, title, state (open, draft, merged or closed), branches, author login, last update and web address.

No email addresses, code or diffs are kept. GitHub's text is shown as plain text, and links go only to `GITHUB_WEB_URL`. Each delivery is kept for 30 days (listed under **Administration > Organization settings > Data kept**), and only the fields above.

When GitHub deletes a branch, it leaves the item. Commits and pull requests stay. **Disconnect** removes everything stored for that repository in that project, in the background. Purging an item removes its links.

## Turning it off

Empty `GITHUB_APP_ID` and restart. The site stops answering GitHub, which then reports failed deliveries. What was already linked still shows on items. To stop deliveries for good, delete the App on GitHub.

To replace a leaked private key or secret, make a new one on the App's page, change the setting, restart, then delete the old key on GitHub.
