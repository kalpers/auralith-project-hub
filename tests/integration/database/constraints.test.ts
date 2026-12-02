import { randomUUID } from "node:crypto";

import { sql, type SQL } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { auditEvents, backgroundJobs, organizations, outboxEvents, users } from "@/db/schema";

import { ownerDb } from "../../helpers/owner-database";
import { getTestOrganizationId } from "../../helpers/organization";

let organizationId: string;
beforeAll(async () => {
  organizationId = await getTestOrganizationId();
});

async function failure(work: PromiseLike<unknown>) {
  const error = await Promise.resolve(work).then(
    () => undefined,
    (caught: Error) => caught.cause as { code: string; constraint_name?: string },
  );
  return { code: error?.code, constraint: error?.constraint_name };
}

const audit = (values: object) =>
  getDatabase()
    .insert(auditEvents)
    .values({
      organizationId,
      event: "organization.created",
      actorType: "system",
      targetType: "organization",
      targetId: organizationId,
      details: {},
      ...values,
    });

const outbox = (values: object) =>
  getDatabase()
    .insert(outboxEvents)
    .values({ organizationId, event: "test.sent", payload: {}, ...values });

it("refuses a second organization", async () => {
  expect(await failure(getDatabase().insert(organizations).values({ name: "Second" }))).toEqual({
    code: "23505",
    constraint: "organizations_singleton_unique",
  });
  expect(
    await failure(getDatabase().insert(organizations).values({ name: "Second", singleton: false })),
  ).toEqual({ code: "23514", constraint: "organizations_singleton_check" });
});

it("refuses an appearance other than system, light or dark", async () => {
  const insert = getDatabase()
    .insert(users)
    .values({
      organizationId,
      email: `${randomUUID()}@example.com`,
      name: "Person",
      appearance: sql`'sepia'` as unknown as "system",
    });
  expect(await failure(insert)).toEqual({ code: "23514", constraint: "users_appearance_check" });
});

it.each([
  [{ actorType: "robot" }, "audit_events_actor_type_check"],
  [{ actorType: "user" }, "audit_events_actor_user_check"],
  [{ actorUserId: randomUUID() }, "audit_events_actor_user_check"],
])("refuses audit values %j", async (values, constraint) => {
  expect(await failure(audit(values))).toEqual({ code: "23514", constraint });
});

it.each([
  [{ status: "lost" }, "outbox_events_status_check"],
  [{ status: "processing" }, "outbox_events_lease_check"],
  [{ status: "processing", leaseToken: randomUUID() }, "outbox_events_lease_check"],
  [{ leaseToken: randomUUID() }, "outbox_events_lease_check"],
  [{ leaseExpiresAt: new Date() }, "outbox_events_lease_check"],
  [{ status: "delivered" }, "outbox_events_delivered_check"],
  [{ deliveredAt: new Date() }, "outbox_events_delivered_check"],
  [{ attempts: -1 }, "outbox_events_attempts_check"],
])("refuses outbox values %j", async (values, constraint) => {
  expect(await failure(outbox(values))).toEqual({ code: "23514", constraint });
});

const job = (values: object) =>
  getDatabase()
    .insert(backgroundJobs)
    .values({ organizationId, kind: "test.count", input: {}, ...values });

it.each([
  [{ status: "lost" }, "background_jobs_status_check"],
  [{ status: "running" }, "background_jobs_lease_check"],
  [{ status: "running", leaseToken: randomUUID() }, "background_jobs_lease_check"],
  [{ leaseExpiresAt: new Date() }, "background_jobs_lease_check"],
  [{ status: "succeeded" }, "background_jobs_finished_check"],
  [{ status: "failed" }, "background_jobs_finished_check"],
  [{ status: "cancelled" }, "background_jobs_finished_check"],
  [{ finishedAt: new Date() }, "background_jobs_finished_check"],
  [{ processedCount: -1 }, "background_jobs_counts_check"],
  [{ skippedCount: -1 }, "background_jobs_counts_check"],
  [{ totalCount: -1 }, "background_jobs_counts_check"],
  [{ attempts: -1 }, "background_jobs_counts_check"],
])("refuses job values %j", async (values, constraint) => {
  expect(await failure(job(values))).toEqual({ code: "23514", constraint });
});

it.each<[string, SQL]>([
  ["update", sql`update audit_events set event = 'changed'`],
  ["delete", sql`delete from audit_events`],
  ["truncate", sql`truncate audit_events`],
  ["cascading truncate", sql`truncate organizations cascade`],
])("the triggers refuse %s of audit rows, even for the owner", async (_name, statement) => {
  const rows = () => getDatabase().select().from(auditEvents);
  const before = await rows();
  expect(before.length).toBeGreaterThan(0);
  expect((await failure(ownerDb().execute(statement))).code).toBe("23001");
  expect(await rows()).toEqual(before);
});

// Phase 17 D18, D20: the role both processes use.
describe("the runtime role", () => {
  it.each<[string, SQL]>([
    ["update audit rows", sql`update audit_events set event = 'changed'`],
    ["delete audit rows", sql`delete from audit_events`],
    ["truncate audit rows", sql`truncate audit_events`],
    ["truncate other tables", sql`truncate outbox_events`],
    ["switch off the audit triggers", sql`alter table audit_events disable trigger user`],
    ["drop a trigger", sql`drop trigger audit_events_append_only_row on audit_events`],
    ["create a table", sql`create table intruder (id int)`],
    ["create a function", sql`create function intruder() returns int language sql as 'select 1'`],
    ["skip triggers", sql`set session_replication_role = replica`],
    ["read migration bookkeeping", sql`select * from drizzle.__drizzle_migrations`],
  ])("can't %s", async (_name, statement) => {
    const rows = () => getDatabase().select().from(auditEvents);
    const before = await rows();
    expect((await failure(getDatabase().execute(statement))).code).toBe("42501");
    expect(await rows()).toEqual(before);
  });

  it("can read and add audit rows", async () => {
    await audit({});
    expect((await getDatabase().select().from(auditEvents)).length).toBeGreaterThan(1);
  });

  it("is not a superuser and owns nothing", async () => {
    const [role] = await getDatabase().execute<{ superuser: boolean; owned: number }>(sql`
      select rolsuper as superuser,
        (select count(*)::int from pg_class c where c.relowner = r.oid) as owned
      from pg_roles r where rolname = current_user`);
    expect(role).toEqual({ superuser: false, owned: 0 });
  });
});
