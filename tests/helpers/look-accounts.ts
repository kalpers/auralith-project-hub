import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  backgroundJobs,
  bulkEditItems,
  dashboardGadgets,
  dashboards,
  groupMemberships,
  groups,
  importRuns,
  itemAccessRequests,
  itemTypes,
  organizationRoleAssignments,
  organizations,
  priorities,
  projectComponents,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  projectVersions,
  savedFilterShares,
  savedFilters,
  sbuMemberships,
  sbus,
  users,
  workItemRestrictionMembers,
  workItemComponents,
  workItemRestrictions,
  workItems,
  workItemVersions,
} from "../../src/db/schema";
import { ROLE_DEFAULTS } from "../../src/modules/permissions/project-permissions";
import { and, eq } from "drizzle-orm";

import type { BuiltInType } from "../../src/modules/work-items/item-rules";
import { applyStarterBoard } from "../../src/modules/boards/boards";
import { applyTemplateTypes } from "../../src/modules/work-items/item-types";
import { applyStarterWorkflow, initialStatusId } from "../../src/modules/workflows/workflows";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import { hashPassword } from "../../src/modules/auth/password-hash";

/**
 * Accounts for the look-and-feel browser test, made directly in the test database, so that file
 * doesn't depend on what other files did: the admin also runs an SBU with a group and a project
 * (Phase 4), so every screen has something to show. Prints their IDs. Test database only.
 */
async function main() {
  const [adminEmail, userEmail, password] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  await ensureOrganization(database);
  const [organization] = await database.select({ id: organizations.id }).from(organizations);
  await database.update(organizations).set({ requireTwoStep: false });
  const passwordHash = await hashPassword(password);
  const make = async (email: string, name: string) => {
    const [user] = await database
      .insert(users)
      .values({ organizationId: organization.id, email, name, status: "active", passwordHash })
      .returning({ id: users.id });
    return user.id;
  };
  const adminId = await make(adminEmail, "Lena Lambert");
  const userId = await make(userEmail, "Pat Plain");
  await database
    .insert(organizationRoleAssignments)
    .values({ organizationId: organization.id, userId: adminId, role: "admin" });
  const organizationId = organization.id;
  const [sbu] = await database
    .insert(sbus)
    .values({ organizationId, name: "Field Research" })
    .returning({ id: sbus.id });
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: sbu.id, userId: adminId, role: "admin" },
    { organizationId, sbuId: sbu.id, userId, role: "member" },
  ]);
  const [group] = await database
    .insert(groups)
    .values({ organizationId, sbuId: sbu.id, name: "Reviewers" })
    .returning({ id: groups.id });
  await database.insert(groupMemberships).values({ organizationId, groupId: group.id, userId });
  await database.insert(groups).values({ organizationId, sbuId: null, name: "Support desk" });
  const [project] = await database
    .insert(projects)
    .values({
      organizationId,
      sbuId: sbu.id,
      key: "LOOK",
      name: "Survey tools",
      description: "Instruments and forms for field surveys.",
      leadUserId: adminId,
      color: "plum",
      template: "scrum",
    })
    .returning({ id: projects.id, key: projects.key });
  await database
    .insert(projectRoleGrants)
    .values({ organizationId, projectId: project.id, role: "member", sbuId: sbu.id });
  await database
    .insert(projectRolePermissions)
    .values(ROLE_DEFAULTS.member.map((permission) => ({ projectId: project.id, role: "member" as const, permission })));
  const statusId = await database.transaction(async (tx) => {
    await applyTemplateTypes(tx, { id: project.id, organizationId, template: "scrum" });
    await applyStarterWorkflow(tx, { id: project.id, organizationId, template: "scrum" });
    await applyStarterBoard(tx, { id: project.id, organizationId, template: "scrum" });
    return initialStatusId(tx, project.id);
  });
  // An item with a formatted description and a subtask, and a restricted item Pat has asked to see.
  const typeId = async (builtIn: BuiltInType) =>
    (
      await database
        .select({ id: itemTypes.id })
        .from(itemTypes)
        .where(and(eq(itemTypes.organizationId, organizationId), eq(itemTypes.builtIn, builtIn)))
    )[0].id;
  const [medium] = await database
    .select({ id: priorities.id })
    .from(priorities)
    .where(and(eq(priorities.organizationId, organizationId), eq(priorities.name, "Medium")));
  const description = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Check the " },
          { type: "text", marks: [{ type: "bold" }], text: "tide tables" },
          { type: "text", text: " first." },
        ],
      },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Calibrate" }] }] },
        ],
      },
    ],
  };
  const item = (number: number, values: Partial<typeof workItems.$inferInsert> = {}) => ({
    organizationId,
    projectId: project.id,
    number,
    itemTypeId: "",
    summary: `Survey form ${number}`,
    priorityId: medium.id,
    reporterUserId: adminId,
    statusId,
    rank: `V${number}`,
    ...values,
  });
  const [first] = await database
    .insert(workItems)
    .values(
      item(1, {
        itemTypeId: await typeId("story"),
        summary: "Print the shoreline survey forms",
        description,
        descriptionSchema: 1,
        assigneeUserId: userId,
        dueDate: "2027-01-15",
      }),
    )
    .returning({ id: workItems.id });
  await database
    .insert(workItems)
    .values(item(2, { itemTypeId: await typeId("subtask"), summary: "Order paper", parentId: first.id }));
  const [hidden] = await database
    .insert(workItems)
    .values(item(3, { itemTypeId: await typeId("bug"), summary: "Private survey notes" }))
    .returning({ id: workItems.id });
  await database.update(projects).set({ itemCounter: 3 }).where(eq(projects.id, project.id));
  await database
    .insert(workItemRestrictions)
    .values({ organizationId, itemId: hidden.id, setByUserId: adminId });
  await database
    .insert(workItemRestrictionMembers)
    .values({ organizationId, itemId: hidden.id, userId: adminId });
  // A saved filter shared with the project, and a finished bulk edit with one item skipped (Phase 14).
  const [filter] = await database
    .insert(savedFilters)
    .values({ organizationId, ownerUserId: adminId, name: "Survey work", query: "project = LOOK order by key", columns: [] })
    .returning({ id: savedFilters.id });
  await database.insert(savedFilterShares).values({ organizationId, filterId: filter.id, projectId: project.id });
  const [job] = await database
    .insert(backgroundJobs)
    .values({
      organizationId,
      kind: "items.bulk-edit",
      status: "succeeded",
      requestedByUserId: adminId,
      input: { changes: [{ field: "priority", value: medium.id }] },
      result: { changed: 1, skipped: 1 },
      processedCount: 1,
      skippedCount: 1,
      totalCount: 2,
      startedAt: new Date(),
      finishedAt: new Date(),
    })
    .returning({ id: backgroundJobs.id });
  await database.insert(bulkEditItems).values([
    { jobId: job.id, organizationId, itemId: first.id, position: 0, outcome: "changed" },
    { jobId: job.id, organizationId, itemId: hidden.id, position: 1, outcome: "skipped", reason: "not-allowed" },
  ]);
  await database.insert(itemAccessRequests).values({
    organizationId,
    projectId: project.id,
    itemId: hidden.id,
    requesterUserId: userId,
    note: "I write the survey reports.",
  });
  // An upload waiting to be matched to fields (Phase 19).
  const [importRun] = await database
    .insert(importRuns)
    .values({
      organizationId,
      projectId: project.id,
      startedByUserId: adminId,
      header: ["Summary", "Type", "Notes"],
      rowCount: 2,
      mapping: { "0": "summary", "1": "type" },
      fileText: "Summary,Type,Notes\nPrint the buoy charts,Task,Keep dry\nOrder rope,Task,\n",
    })
    .returning({ id: importRuns.id });
  // A version and a component on the first item (Phase 15).
  const [version] = await database
    .insert(projectVersions)
    .values({ organizationId, projectId: project.id, name: "Survey 1.0", description: "The first survey season", releaseDate: "2027-02-01" })
    .returning({ id: projectVersions.id });
  const [component] = await database
    .insert(projectComponents)
    .values({ organizationId, projectId: project.id, name: "Field kit", description: "Forms and instruments", defaultAssigneeUserId: userId })
    .returning({ id: projectComponents.id });
  await database.insert(workItemVersions).values({ itemId: first.id, versionId: version.id, kind: "fix" });
  await database.insert(workItemComponents).values({ itemId: first.id, componentId: component.id });
  // A dashboard with a gadget of most kinds (Phase 16).
  const [dashboard] = await database
    .insert(dashboards)
    .values({ organizationId, ownerUserId: adminId, name: "Survey overview", description: "What the survey team watches", layout: 2 })
    .returning({ id: dashboards.id });
  const source = { kind: "project", projectId: project.id };
  await database.insert(dashboardGadgets).values(
    [
      { type: "count-by-field" as const, settings: { source, field: "status", chart: "pie" } },
      { type: "filter-results" as const, settings: { source, columns: ["key", "summary", "status"], rows: 5 } },
      { type: "created-vs-resolved" as const, settings: { source, days: 30 } },
      { type: "count-by-field" as const, settings: { source, field: "priority", chart: "bar" } },
      { type: "activity" as const, settings: { source: { kind: "projects", projectIds: [project.id] } } },
      { type: "text-note" as const, settings: { text: "Survey guide: https://example.com/survey" } },
    ].map((gadget, index) => ({ organizationId, dashboardId: dashboard.id, column: index % 2, position: Math.floor(index / 2), ...gadget })),
  );
  console.log(
    JSON.stringify({
      dashboardId: dashboard.id,
      adminId,
      userId,
      sbuId: sbu.id,
      groupId: group.id,
      projectKey: project.key,
      filterId: filter.id,
      bulkJobId: job.id,
      importRunId: importRun.id,
      itemId: first.id,
      versionId: version.id,
    }),
  );
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
