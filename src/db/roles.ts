import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import postgres from "postgres";

const SCRAM_ITERATIONS = 4096;

/**
 * A SCRAM-SHA-256 verifier, the form PostgreSQL stores (RFC 7677). Sent instead of the password,
 * so the password never reaches the server or its statement log.
 */
export function scramVerifier(password: string, salt = randomBytes(16)): string {
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, SCRAM_ITERATIONS, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/** Tables the runtime role may read and add to, but never change or remove from (16.3, 9.3, 9.5). */
export const APPEND_ONLY_FOR_RUNTIME = [
  "audit_events",
  "work_item_history",
  "workflow_versions",
  "item_work_logs",
] as const;

/** What the runtime role may call to end an item's or a project's life (Phase 18). Constants, no quotes. */
const PURGE_FUNCTIONS = [
  "purge_trashed_items(uuid[])",
  "purge_project_items(uuid, uuid[])",
  "purge_project(uuid)",
] as const;

export type RoleSummary = { runtimeRole: string; created: boolean };

/**
 * Creates or updates the runtime role named in `runtimeUrl`, with its password, and gives it only
 * what the processes need (Phase 1 D5, D6): no superuser, no CREATE, no TRUNCATE, and only
 * SELECT and INSERT on audit and history rows. Run as the owner after every migration, as it covers new tables.
 * Idempotent.
 */
export async function applyRoles(ownerUrl: string, runtimeUrl: string): Promise<RoleSummary> {
  const owner = new URL(ownerUrl);
  const runtime = new URL(runtimeUrl);
  const runtimeRole = decodeURIComponent(runtime.username);
  const password = decodeURIComponent(runtime.password);
  const database = decodeURIComponent(owner.pathname.slice(1));

  if (!runtimeRole || !password) throw new Error("DATABASE_URL must hold a user name and password");
  if (runtimeRole === decodeURIComponent(owner.username)) {
    throw new Error("DATABASE_URL and MIGRATION_DATABASE_URL must use different roles");
  }
  if (owner.host !== runtime.host || owner.pathname !== runtime.pathname) {
    throw new Error("DATABASE_URL and MIGRATION_DATABASE_URL must name the same database");
  }

  const sql = postgres(ownerUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    return await sql.begin(async (tx) => {
      // Role names and passwords can't be parameters in DDL, so the server quotes them with
      // format(). Templates are constants here and hold no quotes.
      const run = async (template: string, ...values: string[]) => {
        const placeholders = values.map((_, index) => `, $${index + 1}::text`).join("");
        const [{ statement }] = await tx.unsafe<{ statement: string }[]>(
          `select format('${template}'${placeholders}) as statement`,
          values,
        );
        await tx.unsafe(statement);
      };

      const [existing] = await tx<{ superuser: boolean; elevated: boolean }[]>`
        select rolsuper as superuser, (rolcreatedb or rolreplication or rolbypassrls) as elevated
        from pg_roles where rolname = ${runtimeRole}`;
      if (existing?.superuser) throw new Error("The runtime role must not be a superuser");
      // Only a role holding SUPERUSER, CREATEDB, REPLICATION or BYPASSRLS may name that attribute,
      // even to turn it off, and production owners hold none (Phase 22). So an update names only
      // what an owner with CREATEROLE may set, and refuses a role a superuser gave more.
      if (existing?.elevated) {
        throw new Error("The runtime role must not have CREATEDB, REPLICATION or BYPASSRLS; a superuser must remove them");
      }
      const verifier = scramVerifier(password);
      if (existing) await run("alter role %I with login nocreaterole noinherit password %L", runtimeRole, verifier);
      else {
        const options = "login nosuperuser nocreatedb nocreaterole noreplication nobypassrls noinherit";
        await run(`create role %I with ${options} password %L`, runtimeRole, verifier);
      }

      await run("grant connect on database %I to %I", database, runtimeRole);
      await run("revoke create on database %I from %I", database, runtimeRole);
      await tx.unsafe("revoke create on schema public from public");
      await run("revoke all on schema public from %I", runtimeRole);
      await run("grant usage on schema public to %I", runtimeRole);
      await run("revoke all on all tables in schema public from %I", runtimeRole);
      await run("grant select, insert, update, delete on all tables in schema public to %I", runtimeRole);
      await run("grant usage, select on all sequences in schema public to %I", runtimeRole);
      // The only way history, work logs and workflow versions are ever deleted: purging trashed
      // items and deleting an archived project (Phase 18 C4). The other purge functions stay the owner's.
      for (const signature of PURGE_FUNCTIONS) {
        await run(`grant execute on function ${signature} to %I`, runtimeRole);
      }
      for (const table of APPEND_ONLY_FOR_RUNTIME) {
        await run("revoke update, delete on %I from %I", table, runtimeRole);
      }
      // Migrations' own bookkeeping stays the owner's.
      const [bookkeeping] = await tx`select 1 from pg_namespace where nspname = 'drizzle'`;
      if (bookkeeping) {
        await tx.unsafe("revoke all on schema drizzle from public");
        await run("revoke all on schema drizzle from %I", runtimeRole);
      }

      return { runtimeRole, created: !existing };
    });
  } finally {
    await sql.end();
  }
}
