import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import type { Database } from "@/db";
import * as schema from "@/db/schema";
import { ensureOrganization } from "@/modules/organization/ensure-organization";
import { BUILT_IN_LINK_TYPES, BUILT_IN_TYPES, DEFAULT_PRIORITIES } from "@/modules/work-items/item-rules";
import { DEFAULT_RESOLUTIONS } from "@/modules/workflows/workflow-rules";

import { migrateTestDatabase, prepareTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

// A separate database, because the shared one's audit rows can't be removed.
const urls = siblingTestDatabase("seed");
let client: postgres.Sql;
let runtime: postgres.Sql;
let database: Database;

beforeAll(async () => {
  await prepareTestDatabase(urls);
  client = postgres(urls.ownerUrl, { max: 5, onnotice: () => {} });
  // The seed runs as the runtime role, as `npm run db:seed` does.
  runtime = postgres(urls.runtimeUrl, { max: 5, onnotice: () => {} });
  database = drizzle(runtime, { schema });
});

afterAll(async () => {
  await client?.end();
  await runtime?.end();
});

it("applies migrations to an empty database, and nothing the second time", async () => {
  const state = async () => ({
    applied: (await client`select hash from drizzle.__drizzle_migrations order by id`).map((r) => r.hash),
    tables: (
      await client`select table_name from information_schema.tables where table_schema = 'public' order by 1`
    ).map((row) => row.table_name),
  });

  const before = await state();
  expect(before.tables).toEqual([
    "account_links",
    "account_notices",
    "audit_events",
    "background_jobs",
    "board_card_fields",
    "board_column_statuses",
    "board_columns",
    "boards",
    "bulk_edit_items",
    "code_host_branch_items",
    "code_host_branches",
    "code_host_commit_items",
    "code_host_commits",
    "code_host_deliveries",
    "code_host_installations",
    "code_host_pull_request_items",
    "code_host_pull_requests",
    "code_host_repositories",
    "code_host_repository_projects",
    "comment_reactions",
    "custom_field_options",
    "custom_fields",
    "dashboard_gadgets",
    "dashboard_shares",
    "dashboards",
    "group_memberships",
    "groups",
    "idempotency_keys",
    "import_run_items",
    "import_run_problems",
    "import_runs",
    "item_access_requests",
    "item_attachments",
    "item_comments",
    "item_due_reminders",
    "item_key_history",
    "item_search_entries",
    "item_types",
    "item_watches",
    "item_work_logs",
    "link_types",
    "notification_preferences",
    "notifications",
    "organization_role_assignments",
    "organizations",
    "outbox_events",
    "priorities",
    "project_components",
    "project_item_type_fields",
    "project_item_types",
    "project_key_history",
    "project_quick_filters",
    "project_role_grants",
    "project_role_permissions",
    "project_versions",
    "projects",
    "recent_views",
    "resolutions",
    "saved_filter_shares",
    "saved_filters",
    "sbu_memberships",
    "sbus",
    "sprints",
    "stored_objects",
    "two_step_credentials",
    "two_step_recovery_codes",
    "user_sessions",
    "users",
    "work_item_components",
    "work_item_field_values",
    "work_item_history",
    "work_item_labels",
    "work_item_links",
    "work_item_restriction_members",
    "work_item_restrictions",
    "work_item_versions",
    "work_items",
    "workflow_statuses",
    "workflow_transitions",
    "workflow_versions",
    "workflows",
  ]);
  await migrateTestDatabase(urls.ownerUrl);
  expect(await state()).toEqual(before);
});

it("seeds one organization and one audit row, at once and again", async () => {
  const results = await Promise.all([ensureOrganization(database), ensureOrganization(database)]);
  expect(results.filter((result) => result.created)).toHaveLength(1);
  expect(await ensureOrganization(database)).toEqual({ created: false });

  const [organization, ...others] = await database.select().from(schema.organizations);
  expect(others).toHaveLength(0);
  const audit = await database.select().from(schema.auditEvents);
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({
    organizationId: organization.id,
    event: "organization.created",
    actorType: "system",
    actorUserId: null,
    targetId: organization.id,
    details: {},
  });
});

it("seeds the built-in item types and the priorities with the organization (D1, C4)", async () => {
  const [organization] = await database.select().from(schema.organizations);
  const types = await database
    .select({ builtIn: schema.itemTypes.builtIn, name: schema.itemTypes.name, level: schema.itemTypes.level })
    .from(schema.itemTypes);
  expect(types.map((type) => type.builtIn).sort()).toEqual(
    BUILT_IN_TYPES.map((type) => type.builtIn).sort(),
  );
  for (const type of BUILT_IN_TYPES) {
    expect(types).toContainEqual({ builtIn: type.builtIn, name: type.name, level: type.level });
  }
  const priorities = await database
    .select({ name: schema.priorities.name, rank: schema.priorities.rank, organizationId: schema.priorities.organizationId })
    .from(schema.priorities);
  expect(priorities.sort((a, b) => a.rank - b.rank).map((priority) => priority.name)).toEqual([
    ...DEFAULT_PRIORITIES,
  ]);
  expect(new Set(priorities.map((priority) => priority.organizationId))).toEqual(
    new Set([organization.id]),
  );
});

it("seeds the built-in link types with the organization (Phase 9 D7)", async () => {
  const [organization] = await database.select().from(schema.organizations);
  const rows = await database
    .select({
      organizationId: schema.linkTypes.organizationId,
      builtIn: schema.linkTypes.builtIn,
      name: schema.linkTypes.name,
      outward: schema.linkTypes.outward,
      inward: schema.linkTypes.inward,
      symmetric: schema.linkTypes.symmetric,
    })
    .from(schema.linkTypes);
  const seeded = rows.map(({ builtIn, name, outward, inward, symmetric }) => ({ builtIn, name, outward, inward, symmetric }));
  expect(seeded.sort((a, b) => a.name.localeCompare(b.name))).toEqual(
    [...BUILT_IN_LINK_TYPES].sort((a, b) => a.name.localeCompare(b.name)),
  );
  expect(new Set(rows.map((row) => row.organizationId))).toEqual(new Set([organization.id]));
});

it("seeds the resolutions with the organization, the default first (Phase 6 C5)", async () => {
  const [organization] = await database.select().from(schema.organizations);
  const rows = await database
    .select({ name: schema.resolutions.name, rank: schema.resolutions.rank, organizationId: schema.resolutions.organizationId })
    .from(schema.resolutions);
  expect(rows.sort((a, b) => a.rank - b.rank).map((row) => row.name)).toEqual([...DEFAULT_RESOLUTIONS]);
  expect(new Set(rows.map((row) => row.organizationId))).toEqual(new Set([organization.id]));
});
