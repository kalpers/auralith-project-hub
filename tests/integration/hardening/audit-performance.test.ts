import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import type { Database } from "@/db";
import * as schema from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { listAuditEvents } from "@/modules/auditing/audit-log";
import type { AuditFilter } from "@/modules/auditing/audit-rules";
import { createSession, resolveSession } from "@/modules/auth/sessions";
import { ensureOrganization } from "@/modules/organization/ensure-organization";
import type { Actor } from "@/modules/permissions/authorize";

import { prepareTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 20 D12: on 1,000,000 generated audit rows, each filter of the viewer answers its first page
 * in about 300 ms. The limit asserted here is looser (it is a regression guard on shared hardware);
 * the real timings are printed and go in the completion report. Its own database.
 */
const urls = siblingTestDatabase("audit20");
const ROWS = 1_000_000;
const LIMIT_MS = 1_500;

let owner: postgres.Sql;
let runtime: postgres.Sql;
let database: Database;
let admin: Actor;
let actorId: string;
let sbuId: string;
let targetId: string;
const timings: Record<string, number> = {};

beforeAll(async () => {
  await prepareTestDatabase(urls);
  owner = postgres(urls.ownerUrl, { max: 1, onnotice: () => {} });
  runtime = postgres(urls.runtimeUrl, { max: 4, onnotice: () => {} });
  database = drizzle(runtime, { schema });
  await ensureOrganization(database);
  const [{ id: organizationId }] = await owner`select id from organizations`;
  const people = await owner`
    insert into users (organization_id, email, name, status, password_hash)
    select ${organizationId}, 'p' || n || '@example.test', 'Person ' || n, 'active', 'x' from generate_series(1, 50) n
    returning id`;
  const sbus = await owner`
    insert into sbus (organization_id, name) select ${organizationId}, 'Unit ' || n from generate_series(1, 8) n returning id`;
  await owner`insert into organization_role_assignments (organization_id, user_id, role) values (${organizationId}, ${people[0].id}, 'admin')`;
  // Person 8 (n % 50 = 7) never signs in (n % 8 = 0), and person 9 (n % 50 = 8) does.
  actorId = people[8].id;
  sbuId = sbus[3].id;
  const events = ["auth.signed-in", "items.deleted", "items.moved", "projects.updated", "lists.changed", "users.name-changed", "sbus.renamed", "imports.started"];
  await owner`
    insert into audit_events (organization_id, event, actor_type, actor_user_id, sbu_id, target_type, target_id, details, occurred_at)
    select ${organizationId}, (${events}::text[])[1 + n % 8], 'user',
      (${people.map((row) => row.id)}::uuid[])[1 + n % 50],
      (${sbus.map((row) => row.id)}::uuid[])[1 + n % 8],
      'work_item', gen_random_uuid(), '{}'::jsonb,
      now() - make_interval(secs => (n::double precision / ${ROWS}) * 63072000)
    from generate_series(1, ${ROWS}) n`;
  const [{ target }] = await owner`select target_id as target from audit_events offset 500000 limit 1`;
  targetId = target;
  await owner`analyze audit_events`;
  const token = await withTransaction(database, (tx) => createSession(tx, { id: people[0].id, organizationId }));
  const live = await resolveSession(database, token);
  if (!live) throw new Error("No session");
  admin = { ...live, requestId: "00000000-0000-4000-8000-000000000001" };
}, 900_000);

afterAll(async () => {
  await runtime?.end();
  await owner?.end();
  console.log(`Audit viewer on ${ROWS.toLocaleString("en-US")} rows (ms): ${JSON.stringify(timings)}`);
});

const filters: Record<string, () => AuditFilter> = {
  "newest page": () => ({}),
  "by kind": () => ({ kind: "items" }),
  "by person who did it": () => ({ actorUserId: actorId }),
  "by SBU": () => ({ sbuId }),
  "by date range": () => ({ from: new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10), to: new Date(Date.now() - 395 * 86_400_000).toISOString().slice(0, 10) }),
  "by kind and person": () => ({ kind: "sign-in", actorUserId: actorId }),
  "by target": () => ({ targetId }),
};

it.each(Object.keys(filters))("answers %s quickly", async (name) => {
  const filter = filters[name]();
  // The first run warms the plan and cache; the second is timed.
  await listAuditEvents(database, admin, { scope: { type: "organization" }, filter });
  const start = performance.now();
  const listing = await listAuditEvents(database, admin, { scope: { type: "organization" }, filter });
  timings[name] = Math.round(performance.now() - start);
  expect(listing.entries.length).toBeGreaterThan(0);
  expect(timings[name]).toBeLessThan(LIMIT_MS);
});
