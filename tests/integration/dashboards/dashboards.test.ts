import { randomUUID } from "node:crypto";

import { eq, gte, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { auditEvents, dashboardGadgets, dashboards, outboxEvents } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { addComment } from "@/modules/comments/comments";
import { MAX_DASHBOARDS, MAX_GADGETS } from "@/modules/dashboards/dashboard-rules";
import {
  addGadget,
  copyDashboard,
  createDashboard,
  deleteDashboard,
  getDashboard,
  listDashboards,
  moveGadgetTo,
  removeGadget,
  setDashboardShares,
  updateDashboard,
  updateGadget,
} from "@/modules/dashboards/dashboards";
import { getGadgetOptions, HIDDEN_FILTER, HIDDEN_PROJECT, viewDashboard, type GadgetView } from "@/modules/dashboards/gadgets";
import { saveFilter } from "@/modules/filters/saved-filters";
import { anonymizeUser, deactivateUser } from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";
import { updateItemField } from "@/modules/work-items/work-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { createGroupRow, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { runningSprint } from "../../helpers/sprints";

// Dashboards and gadgets (14.2 to 14.4, Phase 16 D14 to D24, D30, D31) against PostgreSQL.

const db = () => getDatabase();
const started = new Date();

async function person(options: { admin?: boolean; name?: string } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const version = async (dashboardId: string) =>
  (await db().select({ version: dashboards.version }).from(dashboards).where(eq(dashboards.id, dashboardId)))[0].version;

async function gadget(actor: Actor, dashboardId: string, type: string, settings: unknown) {
  return addGadget(db(), actor, { dashboardId, type, settings, expectedVersion: await version(dashboardId) });
}

const viewOf = (views: GadgetView[], id: string) => views.find((view) => view.id === id)!;

let owner: Person;
let teammate: Person;
let reader: Person;
let stranger: Person;
let orgAdmin: Person;
let sbuId: string;
let groupId: string;
let shared: { id: string; key: string };
let privateProject: { id: string; key: string };
let visibleId: string;
let restrictedId: string;

beforeAll(async () => {
  owner = await person({ name: "Olive Owner" });
  teammate = await person({ name: "Tom Teammate" });
  reader = await person({ name: "Rita Reader" });
  stranger = await person({ name: "Sam Stranger" });
  orgAdmin = await person({ admin: true, name: "Org Admin" });
  sbuId = (await createSbuRow([owner.user, teammate.user, reader.user], [])).id;
  groupId = (await createGroupRow(sbuId, [owner.user, reader.user])).id;
  shared = await createProjectRow(sbuId, owner.user, "scrum");
  privateProject = await createProjectRow(sbuId, owner.user, "kanban");
  await grantRole(shared.id, { type: "user", id: owner.user.id }, "administrator");
  await grantRole(shared.id, { type: "user", id: teammate.user.id }, "member");
  await grantRole(shared.id, { type: "user", id: reader.user.id }, "member");
  await grantRole(privateProject.id, { type: "user", id: owner.user.id }, "administrator");
  visibleId = (await createTestItem(owner.actor, shared.id, { summary: "Visible work", assigneeUserId: reader.user.id })).itemId;
  restrictedId = (
    await createTestItem(owner.actor, shared.id, {
      summary: "Restricted secret",
      restriction: { userIds: [owner.user.id], groupIds: [] },
    })
  ).itemId;
});

describe("making dashboards (D14)", () => {
  it("creates private dashboards with checked names, descriptions and layouts", async () => {
    const id = await createDashboard(db(), owner.actor, { name: "  Team view  ", description: "Line one\nLine two", layout: 3 });
    const dashboard = await getDashboard(db(), owner.actor, id);
    expect(dashboard).toMatchObject({ name: "Team view", description: "Line one\nLine two", layout: 3, mine: true, gadgets: [] });
    expect(await code(() => createDashboard(db(), owner.actor, { name: "team VIEW", description: "", layout: 2 }))).toBe("conflict");
    expect(await code(() => createDashboard(db(), owner.actor, { name: "", description: "", layout: 2 }))).toBe("validation_failed");
    expect(await code(() => createDashboard(db(), owner.actor, { name: "x".repeat(101), description: "", layout: 2 }))).toBe(
      "validation_failed",
    );
    expect(await code(() => createDashboard(db(), owner.actor, { name: "Bad\u0007", description: "", layout: 2 }))).toBe(
      "validation_failed",
    );
    expect(await code(() => createDashboard(db(), owner.actor, { name: "Wide", description: "", layout: 4 }))).toBe(
      "validation_failed",
    );
    expect(await code(() => createDashboard(db(), owner.actor, { name: "Long", description: "y".repeat(501), layout: 1 }))).toBe(
      "validation_failed",
    );
    expect(await code(() => createDashboard(db(), null, { name: "Anon", description: "", layout: 1 }))).toBe("unauthenticated");

    // Private: nobody else finds it, organization admins included.
    for (const other of [teammate, stranger, orgAdmin]) {
      expect(await code(() => getDashboard(db(), other.actor, id))).toBe("not_found");
      expect((await listDashboards(db(), other.actor)).shared.map((row) => row.id)).not.toContain(id);
    }
    expect(await code(() => getDashboard(db(), owner.actor, randomUUID()))).toBe("not_found");
  });

  it("allows 50 dashboards per person", async () => {
    const busy = await person();
    for (let index = 0; index < MAX_DASHBOARDS; index += 1) {
      await createDashboard(db(), busy.actor, { name: `Board ${index}`, description: "", layout: 1 });
    }
    expect(await code(() => createDashboard(db(), busy.actor, { name: "One more", description: "", layout: 1 }))).toBe("conflict");
    const { mine, limit } = await listDashboards(db(), busy.actor);
    expect(mine).toHaveLength(MAX_DASHBOARDS);
    expect(limit).toBe(MAX_DASHBOARDS);
  });

  it("renames and narrows a dashboard, folding gadgets into the last column, and checks the version", async () => {
    const id = await createDashboard(db(), owner.actor, { name: `Fold ${randomUUID()}`, description: "", layout: 3 });
    const first = await gadget(owner.actor, id, "text-note", { text: "first" });
    const second = await gadget(owner.actor, id, "text-note", { text: "second" });
    const third = await gadget(owner.actor, id, "text-note", { text: "third" });
    expect((await getDashboard(db(), owner.actor, id)).gadgets.map((g) => [g.id, g.column])).toEqual([
      [first, 0],
      [second, 1],
      [third, 2],
    ]);
    await updateDashboard(db(), owner.actor, {
      dashboardId: id,
      name: "Folded",
      description: "",
      layout: 1,
      expectedVersion: await version(id),
    });
    const folded = await getDashboard(db(), owner.actor, id);
    expect(folded.gadgets.map((g) => [g.id, g.column, g.position])).toEqual([
      [first, 0, 0],
      [second, 0, 1],
      [third, 0, 2],
    ]);
    expect(
      await code(() =>
        updateDashboard(db(), owner.actor, { dashboardId: id, name: "Stale", description: "", layout: 2, expectedVersion: 1 }),
      ),
    ).toBe("conflict");
  });
});

describe("sharing and copying (D15)", () => {
  it("shares like a filter: members see it, only the owner changes it, anyone it reaches may copy it", async () => {
    const id = await createDashboard(db(), owner.actor, { name: `Shared ${randomUUID()}`, description: "", layout: 2 });
    await gadget(owner.actor, id, "text-note", { text: "Hello team" });
    await setDashboardShares(db(), owner.actor, {
      dashboardId: id,
      groupIds: [groupId],
      sbuIds: [],
      projectIds: [],
      expectedVersion: await version(id),
    });
    const forReader = await getDashboard(db(), reader.actor, id);
    expect(forReader).toMatchObject({ mine: false, ownerName: "Olive Owner", shares: null });
    expect(forReader.gadgets[0].gadget).toBeNull();
    expect((await listDashboards(db(), reader.actor)).shared.map((row) => row.id)).toContain(id);
    expect(await code(() => getDashboard(db(), teammate.actor, id))).toBe("not_found");

    // Only the owner changes it; to others it's not there to change.
    const v = await version(id);
    expect(
      await code(() => updateDashboard(db(), reader.actor, { dashboardId: id, name: "Mine now", description: "", layout: 1, expectedVersion: v })),
    ).toBe("not_found");
    expect(await code(() => deleteDashboard(db(), reader.actor, { dashboardId: id }))).toBe("not_found");
    expect(await code(() => gadget(reader.actor, id, "text-note", { text: "graffiti" }))).toBe("not_found");
    expect(
      await code(() =>
        setDashboardShares(db(), reader.actor, { dashboardId: id, groupIds: [], sbuIds: [], projectIds: [], expectedVersion: v }),
      ),
    ).toBe("not_found");

    const copy = await copyDashboard(db(), reader.actor, { dashboardId: id, name: "My copy" });
    const copied = await getDashboard(db(), reader.actor, copy);
    expect(copied).toMatchObject({ mine: true, name: "My copy" });
    expect(copied.gadgets).toHaveLength(1);
    expect(await code(() => copyDashboard(db(), teammate.actor, { dashboardId: id, name: "Nope" }))).toBe("not_found");

    // Sharing with a group the owner isn't in, or a project they can't browse, is refused.
    const otherGroup = await createGroupRow(sbuId, [teammate.user]);
    const foreign = await createProjectRow(sbuId, teammate.user);
    for (const share of [{ groupIds: [otherGroup.id] }, { projectIds: [foreign.id] }]) {
      expect(
        await code(() =>
          setDashboardShares(db(), owner.actor, {
            dashboardId: id,
            groupIds: [],
            sbuIds: [],
            projectIds: [],
            ...share,
            expectedVersion: v,
          }),
        ),
      ).toBe("validation_failed");
    }
  });

  it("deletes an anonymized person's dashboards", async () => {
    const leaver = await person();
    const id = await createDashboard(db(), leaver.actor, { name: "Leaving", description: "", layout: 1 });
    await gadget(leaver.actor, id, "assigned-to-me", {});
    await deactivateUser(db(), orgAdmin.actor, leaver.user.id);
    await anonymizeUser(db(), orgAdmin.actor, leaver.user.id);
    expect(await db().select().from(dashboards).where(eq(dashboards.id, id))).toEqual([]);
    expect(await db().select().from(dashboardGadgets).where(eq(dashboardGadgets.dashboardId, id))).toEqual([]);
  });
});

describe("gadgets (D16 to D24)", () => {
  it("checks settings per type and that the owner can open each source now", async () => {
    const id = await createDashboard(db(), owner.actor, { name: `Checks ${randomUUID()}`, description: "", layout: 2 });
    const bad = [
      ["unknown", {}],
      ["text-note", { text: "" }],
      ["text-note", { text: "x".repeat(2001) }],
      ["text-note", { text: "hi", html: "<b>" }],
      ["filter-results", { source: { kind: "project", projectId: shared.id }, columns: [], rows: 7 }],
      ["count-by-field", { source: { kind: "project", projectId: shared.id }, field: "summary", chart: "pie" }],
      ["activity", { source: { kind: "projects", projectIds: [] } }],
      // A Kanban project has no sprints.
      ["sprint-burndown", { projectId: privateProject.id, unit: "count" }],
    ] as const;
    for (const [type, settings] of bad) {
      expect(await code(() => gadget(owner.actor, id, type, settings)), type).toBe("validation_failed");
    }
    // The teammate can't browse the private project or open the owner's private filter.
    const mine = await createDashboard(db(), teammate.actor, { name: `Sources ${randomUUID()}`, description: "", layout: 1 });
    const filterId = await saveFilter(db(), owner.actor, { name: `Private ${randomUUID()}`, query: "", columns: [] });
    expect(
      await code(() =>
        gadget(teammate.actor, mine, "filter-results", {
          source: { kind: "project", projectId: privateProject.id },
          columns: [],
          rows: 5,
        }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() => gadget(teammate.actor, mine, "created-vs-resolved", { source: { kind: "filter", filterId }, days: 7 })),
    ).toBe("validation_failed");
    const options = await getGadgetOptions(db(), teammate.actor);
    expect(options.projects.map((p) => p.id)).not.toContain(privateProject.id);
    expect(options.filters.map((f) => f.id)).not.toContain(filterId);
  });

  it("allows 20 gadgets, moves them between columns and renumbers after a removal", async () => {
    const id = await createDashboard(db(), owner.actor, { name: `Full ${randomUUID()}`, description: "", layout: 2 });
    const ids: string[] = [];
    for (let index = 0; index < MAX_GADGETS; index += 1) ids.push(await gadget(owner.actor, id, "text-note", { text: `n${index}` }));
    expect(await code(() => gadget(owner.actor, id, "text-note", { text: "too many" }))).toBe("conflict");

    // Added to the shortest column: they alternate.
    const placed = await getDashboard(db(), owner.actor, id);
    expect(placed.gadgets.filter((g) => g.column === 0)).toHaveLength(10);

    await moveGadgetTo(db(), owner.actor, { gadgetId: ids[1], column: 0, index: 0, expectedVersion: await version(id) });
    const moved = await getDashboard(db(), owner.actor, id);
    expect(moved.gadgets.find((g) => g.id === ids[1])).toMatchObject({ column: 0, position: 0 });
    expect(moved.gadgets.filter((g) => g.column === 0).map((g) => g.position)).toEqual([...Array(11).keys()]);
    expect(
      await code(() => moveGadgetTo(db(), owner.actor, { gadgetId: ids[1], column: 2, index: 0, expectedVersion: moved.version })),
    ).toBe("validation_failed");
    expect(
      await code(() => moveGadgetTo(db(), owner.actor, { gadgetId: ids[1], column: 1, index: 0, expectedVersion: 1 })),
    ).toBe("conflict");

    await removeGadget(db(), owner.actor, { gadgetId: ids[1], expectedVersion: moved.version });
    const after = await getDashboard(db(), owner.actor, id);
    expect(after.gadgets).toHaveLength(MAX_GADGETS - 1);
    expect(after.gadgets.filter((g) => g.column === 0).map((g) => g.position)).toEqual([...Array(10).keys()]);
    expect(await code(() => removeGadget(db(), reader.actor, { gadgetId: ids[2], expectedVersion: after.version }))).toBe(
      "not_found",
    );
  });

  it("shows each viewer only what they can view, and the unshared-source message without its name (D17)", async () => {
    const filterName = `Owner only ${randomUUID()}`;
    const privateFilter = await saveFilter(db(), owner.actor, { name: filterName, query: `project = ${shared.key}`, columns: [] });
    const id = await createDashboard(db(), owner.actor, { name: `View ${randomUUID()}`, description: "", layout: 3 });
    const list = await gadget(owner.actor, id, "filter-results", {
      source: { kind: "project", projectId: shared.id },
      columns: ["key", "summary"],
      rows: 10,
    });
    const count = await gadget(owner.actor, id, "count-by-field", {
      source: { kind: "project", projectId: shared.id },
      field: "status category",
      chart: "pie",
    });
    const hiddenFilter = await gadget(owner.actor, id, "filter-results", {
      source: { kind: "filter", filterId: privateFilter },
      columns: [],
      rows: 5,
    });
    const hiddenProject = await gadget(owner.actor, id, "created-vs-resolved", {
      source: { kind: "project", projectId: privateProject.id },
      days: 7,
    });
    const assigned = await gadget(owner.actor, id, "assigned-to-me", {});
    const note = await gadget(owner.actor, id, "text-note", { text: "See https://example.com/guide." });
    const burndown = await gadget(owner.actor, id, "sprint-burndown", { projectId: shared.id, unit: "count" });
    await setDashboardShares(db(), owner.actor, {
      dashboardId: id,
      groupIds: [groupId],
      sbuIds: [],
      projectIds: [],
      expectedVersion: await version(id),
    });

    const forOwner = await viewDashboard(db(), owner.actor, id);
    const forReader = await viewDashboard(db(), reader.actor, id);

    const ownerList = viewOf(forOwner.views, list);
    const readerList = viewOf(forReader.views, list);
    if (ownerList.type !== "filter-results" || ownerList.state !== "ok") throw new Error("list");
    if (readerList.type !== "filter-results" || readerList.state !== "ok") throw new Error("list");
    expect(ownerList.data.rows.map((row) => row.id)).toContain(restrictedId);
    expect(readerList.data.rows.map((row) => row.id)).toEqual([visibleId]);
    expect(readerList.data.total).toBe(1);

    const readerCount = viewOf(forReader.views, count);
    if (readerCount.type !== "count-by-field" || readerCount.state !== "ok") throw new Error("count");
    expect(readerCount.data.total).toBe(1);
    expect(readerCount.data.slices[0].href).toContain("/search?q=");

    for (const [gadgetId, message] of [
      [hiddenFilter, HIDDEN_FILTER],
      [hiddenProject, HIDDEN_PROJECT],
    ] as const) {
      expect(viewOf(forReader.views, gadgetId)).toMatchObject({ state: "refused", message });
      expect(viewOf(forOwner.views, gadgetId).state).toBe("ok");
    }
    const readerText = JSON.stringify(forReader);
    expect(readerText).not.toContain(filterName);
    expect(readerText).not.toContain(privateProject.key);
    expect(readerText).not.toContain("Restricted secret");

    // "Assigned to me" is the viewer's own.
    const readerAssigned = viewOf(forReader.views, assigned);
    if (readerAssigned.type !== "assigned-to-me" || readerAssigned.state !== "ok") throw new Error("assigned");
    expect(readerAssigned.data.rows.map((row) => row.id)).toEqual([visibleId]);
    const ownerAssigned = viewOf(forOwner.views, assigned);
    if (ownerAssigned.type !== "assigned-to-me" || ownerAssigned.state !== "ok") throw new Error("assigned");
    expect(ownerAssigned.data.rows).toEqual([]);

    expect(viewOf(forReader.views, note)).toMatchObject({ state: "ok", data: { text: "See https://example.com/guide." } });
    expect(viewOf(forReader.views, burndown)).toMatchObject({ state: "ok", data: { sprintName: null, report: null } });

    // With a sprint running, the burndown shows it, counting only the reader's items.
    await runningSprint(owner.actor, shared.id, [visibleId, restrictedId]);
    const again = viewOf((await viewDashboard(db(), reader.actor, id)).views, burndown);
    if (again.type !== "sprint-burndown" || again.state !== "ok") throw new Error("burndown");
    expect(again.data.report?.start.remaining).toBe(1);

    // Losing the dashboard's share loses it all, as not found.
    expect(await code(() => viewDashboard(db(), teammate.actor, id))).toBe("not_found");
    expect(await code(() => viewDashboard(db(), orgAdmin.actor, id))).toBe("not_found");
  });

  it("lists activity without description or comment text, with Show more up to 100 (C4, D22)", async () => {
    const project = await createProjectRow(sbuId, owner.user);
    await grantRole(project.id, { type: "user", id: owner.user.id }, "administrator");
    await grantRole(project.id, { type: "user", id: reader.user.id }, "member");
    const item = await createTestItem(owner.actor, project.id, {
      summary: "Activity item",
      description: paragraphDoc("Secret description words"),
    });
    await createTestItem(owner.actor, project.id, {
      summary: "Hidden activity",
      restriction: { userIds: [owner.user.id], groupIds: [] },
    });
    await addComment(db(), owner.actor, { itemId: item.itemId, replyToId: null, body: paragraphDoc("Secret comment words"), requestKey: randomUUID() });
    await updateItemField(db(), owner.actor, {
      itemId: item.itemId,
      field: "description",
      shown: paragraphDoc("Secret description words"),
      value: paragraphDoc("Changed secret description"),
    });
    for (let index = 0; index < 25; index += 1) {
      const saved = await updateItemField(db(), owner.actor, {
        itemId: item.itemId,
        field: "summary",
        shown: index === 0 ? "Activity item" : `Activity item ${index - 1}`,
        value: `Activity item ${index}`,
      });
      expect(saved.outcome).toBe("saved");
    }

    const id = await createDashboard(db(), reader.actor, { name: `Activity ${randomUUID()}`, description: "", layout: 1 });
    const activityId = await gadget(reader.actor, id, "activity", { source: { kind: "projects", projectIds: [project.id] } });
    const first = viewOf((await viewDashboard(db(), reader.actor, id)).views, activityId);
    if (first.type !== "activity" || first.state !== "ok") throw new Error("activity");
    expect(first.data.entries).toHaveLength(20);
    expect(first.data.more).toBe(true);
    const text = JSON.stringify(first);
    expect(text).not.toContain("Secret");
    expect(text).not.toContain("Hidden activity");

    const more = viewOf((await viewDashboard(db(), reader.actor, id, { activity: { gadgetId: activityId, limit: 100 } })).views, activityId);
    if (more.type !== "activity" || more.state !== "ok") throw new Error("activity");
    expect(more.data.entries.length).toBeGreaterThan(25);
    expect(more.data.entries.some((entry) => entry.text === "commented")).toBe(true);
    expect(more.data.entries.some((entry) => entry.text === "created")).toBe(true);
    expect(JSON.stringify(more)).not.toContain("Secret");
  });

  it("keeps note text and settings out of audit, outbox and events (D31)", async () => {
    const id = await createDashboard(db(), owner.actor, { name: `Quiet ${randomUUID()}`, description: "", layout: 1 });
    const noteId = await gadget(owner.actor, id, "text-note", { text: "Confidential note body" });
    await updateGadget(db(), owner.actor, {
      gadgetId: noteId,
      settings: { text: "Confidential note body two" },
      expectedVersion: await version(id),
    });
    const audit = await db().select().from(auditEvents).where(gte(auditEvents.occurredAt, started));
    const outbox = await db().select().from(outboxEvents).where(gte(outboxEvents.createdAt, started));
    expect(JSON.stringify(audit)).not.toContain("Confidential");
    expect(JSON.stringify(outbox)).not.toContain("Confidential");
    expect(audit.some((row) => row.event.startsWith("dashboard"))).toBe(false);
    const [stored] = await db().execute<{ settings: unknown }>(sql`select settings from dashboard_gadgets where id = ${noteId}`);
    expect(stored.settings).toEqual({ text: "Confidential note body two" });
  });
});
