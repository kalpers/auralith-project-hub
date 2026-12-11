# Installing with Docker Compose

How to run Auralith Project Hub on one Linux server with Docker Compose: the app, PostgreSQL 17, uploaded files and automatic HTTPS. For EC2 with RDS and S3, read this guide first, then `docs/Install-AWS.md`.

## What runs

| Service | What it does |
|---|---|
| `proxy` | Caddy. Gets and renews the HTTPS certificate, and passes requests to the web process. The only service reachable from outside, on ports 80 and 443. |
| `web` | The app: pages, live updates, and the background worker. **Exactly one runs.** Never scale it: the worker, rate limits and live updates live inside it. |
| `migrate` | Runs before `web` on every start: applies new migrations, sets up the database roles and creates the organization, then stops. |
| `postgres` | PostgreSQL 17, only with `--profile database`. Leave it out to use another server, such as RDS. |
| `tools` | Admin and backup commands, run with `docker compose run --rm tools <command>`. Never started by `up`. |
| `clamav` | Optional virus scanning, with `--profile clamav`. Needs about 3 GB of memory. |

The web process gets only the runtime database role, which can't change the schema. The schema owner's password goes only to `migrate` and `tools`, and the PostgreSQL superuser's only to `postgres`.

## You need

- A Linux server with at least 2 CPUs and 4 GB of memory (8 GB with ClamAV), and Docker Engine with the Compose plugin (`docker compose version` shows 2.24 or later).
- A DNS name, such as `projects.example.com`, pointing at the server, and ports 80 and 443 open to the people who will use it. Caddy needs both to get a certificate from Let's Encrypt.
- Optional: an SMTP server for email. Without one, administrators hand out invitation and reset links themselves.

## Install

1. Get the deployment files: clone the repository at a release tag, or copy its `deploy` folder.

   ```
   git clone --branch v1.0.0 https://github.com/kalpers/auralith-project-hub.git /srv/auralith
   cd /srv/auralith/deploy
   ```

2. Make the settings file and keep it private:

   ```
   cp .env.example .env
   chmod 600 .env
   ```

3. Fill in `.env`:
   - `APP_BASE_URL=https://projects.example.com` and `SITE_ADDRESS=projects.example.com`;
   - `CADDY_TLS`: your email address, for Let's Encrypt notices;
   - `APP_SECRET`: the output of `openssl rand -base64 32`;
   - `POSTGRES_SUPERUSER_PASSWORD`, `OWNER_PASSWORD` and `RUNTIME_PASSWORD`: three different outputs of `openssl rand -hex 32`;
   - the `SMTP_` settings, if you have email.

   Keep a copy of `.env` somewhere safe and separate from the backups. If `APP_SECRET` is lost, everyone is signed out and must set up two-step sign-in again.

4. Start everything:

   ```
   docker compose --profile database up -d --wait
   ```

   The first start pulls the image, makes the database, runs the migrations and gets a certificate. `docker compose ps` should show `proxy`, `web` and `postgres` running and healthy, and `migrate` exited with code 0.

5. Make the first administrator:

   ```
   docker compose run --rm tools create-admin --email you@example.com --name "Your Name"
   ```

   Open the link it prints to set the password. If the link expires or the password is lost, `docker compose run --rm tools recover-admin --email you@example.com` makes a new one.

6. Set up backups, as in "With Docker Compose" in `docs/Backups.md`. Do it now, not later.

## Building the image yourself

The image comes from `ghcr.io/kalpers/auralith-project-hub`. To build it from the source instead (it needs about 4 GB of memory):

```
docker compose build
docker compose --profile database up -d --wait
```

Set `IMAGE` in `.env` to a local name, such as `auralith-project-hub:local`, so a later `up` doesn't pull the published one over it.

## Files

Uploaded files are kept in the `files` volume, at `/data/files` inside the containers. To use S3 or another S3-compatible store, set `FILE_STORAGE=s3`, `S3_BUCKET` and `S3_REGION` (and `S3_ENDPOINT` outside AWS). The bucket must block public access. Leave the keys empty on AWS to use the instance role.

## Virus scanning

```
docker compose --profile database --profile clamav up -d --wait
```

with `CLAMAV_HOST=clamav` in `.env`. ClamAV downloads its signatures when it starts, which takes a few minutes; uploads are refused until it answers. `CLAMAV_STREAM_MAX_LENGTH` must be at least the largest upload allowed in Administration, or larger files are refused.

## GitHub

To show branches, commits and pull requests on work items, create a GitHub App and set the `GITHUB_*` settings in `.env`, as `docs/GitHub-Integration.md` describes. Put the App's private key in the `github` folder beside `compose.yml` (`GITHUB_KEY_DIRECTORY`), readable by user 1000:

```
mkdir -p github && cp ~/app.private-key.pem github/app.pem
sudo chown 1000:1000 github/app.pem && chmod 600 github/app.pem
```

and set `GITHUB_APP_PRIVATE_KEY_FILE=/run/github/app.pem`. GitHub must reach the site's address over HTTPS with a certificate it trusts, so `CADDY_TLS=internal` doesn't work for this. Run `docker compose up -d --wait` again to apply it.

## Behind another proxy or a load balancer

Caddy can be replaced by your own reverse proxy or an AWS load balancer that ends TLS. Then:

- remove the `proxy` service, or stop it, and publish `web`'s port 3200 only to that proxy;
- set `TRUSTED_PROXY_HOPS` to the number of proxies that add to `X-Forwarded-For`, or rate limits count the proxy's address instead of each person's;
- pass server-sent events through without buffering (`/api/live/...`), and allow uploads of at least the largest allowed size.

## Every day

- `docker compose logs -f web` shows the app's logs, as JSON lines. Logs rotate at 10 MB, five files per service.
- `docker compose ps` shows health. `https://<your site>/api/health` answers 200 while the database is reachable.
- Updates: `docs/Upgrading.md`.
- Backups: `docs/Backups.md`.

## Without Docker

The app also runs as `npm ci && npm run build && npm start` on a server with Node 26 and PostgreSQL 17, using the root `.env.example`. `npm start` applies migrations first, so it needs `MIGRATION_DATABASE_URL`; to migrate separately, run `npm run db:migrate` and start with `npx next start -H 127.0.0.1 -p 3200`. Put a TLS proxy in front, and set `TRUSTED_PROXY_HOPS`. This way isn't tested beyond what CI already runs.
