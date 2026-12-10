# Security

## Reporting a problem

Please report security problems privately, through GitHub's private vulnerability reporting: on this repository, open **Security > Report a vulnerability**. Don't open a public issue, discussion or pull request for one.

Include what you found, the version, and the steps to reproduce it. You'll get an answer within a week. Once a fix is released, the advisory is published, with credit to you unless you'd rather not.

## Supported versions

| Version | Fixes |
|---|---|
| The latest 1.x release | Yes |
| Anything older | No: upgrade to the latest release (`docs/Upgrading.md`) |

## In scope

The app, the image and the deployment files in this repository. Problems in a dependency should go to that project; tell us too if it affects Auralith Project Hub.

## Keeping an installation safe

- Keep `.env` private (`chmod 600`), and `APP_SECRET` and the database passwords out of backups and chat.
- Upgrade when a release fixes a security problem; `CHANGELOG.md` says so.
- Keep backups encrypted and off the server (`docs/Backups.md`).
- Leave only the proxy reachable from outside, as `deploy/compose.yml` does.
