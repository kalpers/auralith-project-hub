# Upgrading

How to move a Docker Compose installation (`docs/Install-Docker.md`) to a newer Auralith Project Hub. Read the new version's entry in `CHANGELOG.md` first.

## Steps

1. **Back up**, and check the backup:

   ```
   cd /srv/auralith/deploy
   docker compose run --rm tools backup --to /backups/before-1.1.0
   docker compose run --rm tools backup-verify --from /backups/before-1.1.0
   ```

2. **Get the new version.** If you cloned the repository, `git fetch --tags && git checkout v1.1.0`, so the deployment files match the image. Compare `.env.example` with your `.env` for new settings.

   If `IMAGE` in `.env` names a version, such as `ghcr.io/kalpers/auralith-project-hub:1.0.0`, change it. Then:

   ```
   docker compose pull
   ```

   If you build the image yourself, run `docker compose build` instead.

3. **Start it:**

   ```
   docker compose --profile database up -d --wait
   ```

   Leave out `--profile database` if you use RDS or another PostgreSQL. The `migrate` service applies the new migrations before the new web process starts, so there are a few seconds when the site doesn't answer.

4. **Check it:** `docker compose ps` shows `web` healthy and `migrate` exited with code 0. Sign in and open a few items and files.

If `migrate` fails, the old web process has already stopped, and the new one doesn't start. `docker compose logs migrate` says why. Pending migrations run in one transaction, so a failed run changes nothing. Fix the cause, or go back as below.

## Going back

Migrations only go forward, so an older version can't run on a database a newer one has migrated. To go back, restore the backup from step 1 into an empty database with the older version, as "With Docker Compose" in `docs/Backups.md` describes. Anything changed after the upgrade is lost, so decide quickly.

## Versions

Versions follow `MAJOR.MINOR.PATCH`. Upgrading to any later version applies every migration in between, so versions can be skipped. A backup records the version that took it, and a newer backup is refused by an older version.
