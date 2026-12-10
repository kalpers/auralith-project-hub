# Backups

How to back up and restore an Auralith Project Hub installation: the database and the uploaded files, together (17.3, Phase 20).

## What a backup holds

A backup is one folder:

| Item | What it is |
|---|---|
| `database.dump` | The whole database, from `pg_dump` in its custom format. It includes the audit log, item history, work logs and CSV files held for imports. |
| `files/` | Every stored file the database refers to (attachments, images in descriptions and comments, profile photos), named by its storage key |
| `manifest.json` | When the backup was taken, the Auralith Project Hub version, the number of migrations, a SHA-256 checksum of each item, and the number of rows in each table |

**A backup holds everything:** descriptions, comments, files, names, email addresses and password hashes. Protect it the way you protect the server itself.

A backup never holds `APP_SECRET` or `.env`. Keep them separately and just as safely. Without the same `APP_SECRET`, a restored installation signs everyone out and everyone has to set up two-step sign-in again, because the two-step secrets can't be read.

## Before the first backup

Install the PostgreSQL 17 client tools (`pg_dump` and `pg_restore`). Their version must be 17, the same as the server's.

- **Windows:** `winget install --id PostgreSQL.PostgreSQL.17 --exact --override "--mode unattended --unattendedmodeui none --disable-components server,pgAdmin,stackbuilder"`. This installs only the command-line tools. Then set `POSTGRES_BIN_DIR=C:\Program Files\PostgreSQL\17\bin` in `.env`.
- **Ubuntu or Debian:** add the PostgreSQL apt repository (https://www.postgresql.org/download/linux/ubuntu/), then `sudo apt-get install postgresql-client-17`. Set `POSTGRES_BIN_DIR=/usr/lib/postgresql/17/bin` unless version 17 is first on `PATH`.
- **Amazon Linux 2023:** `sudo dnf install postgresql17`.

Backups connect as the schema owner in `MIGRATION_DATABASE_URL`, and read files through the storage in `.env` (`FILE_STORAGE`, disk or S3). The owner role is the one that owns the schema. In production it should not be a superuser: it needs to own the database's schema and be able to read every table, nothing more. The web process uses the separate runtime role from `DATABASE_URL`, which can't change the schema and can only read and add audit rows.

## Taking a backup

```
npm run backup -- --to D:\backups\auralith-2026-12-09
```

The folder must be new or empty. Auralith Project Hub can keep running while the backup is taken. The database is dumped from one snapshot, and then exactly the files that snapshot refers to are copied. A removed file stays in storage for a day before it is deleted, so none the snapshot refers to disappears while the copy runs.

If the command warns that some files were already missing from storage, the installation had lost them before the backup. The backup is still usable; those files show as unavailable after a restore, as they do now.

## Checking a backup

```
npm run backup:verify -- --from D:\backups\auralith-2026-12-09
```

This checks every checksum and that `pg_restore` can read the dump. It changes nothing. Check a backup after copying it somewhere else.

## Restoring

Restore into a **new, empty** database and an **empty** file store. The restore refuses a database that has tables, or a file store that already holds the backup's files, so it can't overwrite a live installation.

1. Install the same or a newer Auralith Project Hub, and use the original `APP_SECRET` in `.env`.
2. Create the empty database. With Docker Compose, a new volume does this.
3. Point `MIGRATION_DATABASE_URL`, `DATABASE_URL` and the file storage settings at the new database and storage.
4. Run:

   ```
   npm run backup:restore -- --from D:\backups\auralith-2026-12-09
   npm run db:migrate
   ```

The restore checks the backup first, loads the dump as the owner, sets up the runtime role, gathers the tables' statistics for the query planner (`ANALYZE`), writes the files back and compares every table's row count with the manifest. `npm run db:migrate` then applies any migrations newer than the backup. A backup from a newer Auralith Project Hub than the one restoring it is refused.

A backup from disk can be restored to S3 or the other way round: set `FILE_STORAGE` for the new installation before restoring.

## Running it every day

Auralith Project Hub has no schedule of its own. Use the system's:

- **Windows:** Task Scheduler, a daily task running `npm run backup -- --to <a new folder named by date>` in the Auralith Project Hub folder.
- **Linux:** a systemd timer or a cron entry, such as `30 2 * * * cd /srv/auralith && npm run backup -- --to /var/backups/auralith/$(date +\%F)`.

Then:

- **Keep copies off the machine**, such as in another building, another cloud account or an S3 bucket with versioning and object lock.
- **Encrypt them at rest.** The scripts don't encrypt; use the storage's encryption, or an encrypted archive before copying.
- **Delete old backups** on a schedule you choose, such as daily ones for 30 days and monthly ones for a year.
- **Test a restore every quarter** into a scratch database and file store, then open a few items and files.

## With Docker Compose

An installation from `docs/Install-Docker.md` runs the same commands through the `tools` service. The image already has the PostgreSQL 17 client tools. Backups go to `BACKUP_DIRECTORY` on the server (`deploy/backups` unless you change it), which the container sees as `/backups`. Make that folder once, owned by the image's user (1000):

```
cd deploy
mkdir -p backups && sudo chown 1000:1000 backups
docker compose run --rm tools backup --to /backups/$(date +%F)
docker compose run --rm tools backup-verify --from /backups/$(date +%F)
```

To restore onto a new server, or after losing the volumes:

1. Copy `deploy/.env` with the original `APP_SECRET`, and the backup folder into `BACKUP_DIRECTORY`.
2. Start only the database, which a new volume creates empty: `docker compose --profile database up -d --wait postgres`. With RDS, create the empty database as `docs/Install-AWS.md` describes.
3. `docker compose run --rm tools backup-restore --from /backups/2026-12-09`
4. `docker compose --profile database up -d`. The `migrate` service applies any newer migrations before the web process starts.

A daily systemd timer, as root on the server (change `/srv/auralith` to where the repository or `deploy` folder is):

```
# /etc/systemd/system/auralith-backup.service
[Unit]
Description=Auralith Project Hub backup
[Service]
Type=oneshot
WorkingDirectory=/srv/auralith/deploy
ExecStart=/bin/sh -c 'docker compose run --rm tools backup --to /backups/$(date +%%F)'

# /etc/systemd/system/auralith-backup.timer
[Unit]
Description=Daily Auralith Project Hub backup
[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
[Install]
WantedBy=timers.target
```

Then `sudo systemctl enable --now auralith-backup.timer`. The advice in "Running it every day" still applies: copy backups off the server, encrypt them and delete old ones.

On AWS, RDS automated snapshots and S3 versioning are worth having too, but they don't replace this backup: only this one keeps the database and the files consistent with each other.

## What a backup keeps that the app has removed

Backups keep their contents for as long as you keep the backups. An item purged from the trash, a deleted project, a removed attachment and a removed comment all stay in the backups taken before their removal, until those backups are deleted. If something must be gone everywhere, delete or rewrite the older backups too.

The audit log is never removed from the running installation, and the "Data kept" section of the organization settings lists how long everything else is kept.
