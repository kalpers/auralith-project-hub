#!/bin/sh
# Runs once, on an empty data volume (Phase 22 D4). Makes the schema owner without superuser, as
# docs/Backups.md advises, with CREATEROLE so migrations can set up the runtime role, and the
# database it owns. The app never uses the `postgres` superuser.
set -eu

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres \
  -v owner="$OWNER_ROLE" -v password="$OWNER_PASSWORD" -v database="$DATABASE_NAME" <<'SQL'
create role :"owner" with login nosuperuser createrole nocreatedb password :'password';
create database :"database" with owner :"owner";
revoke all on database :"database" from public;
SQL
