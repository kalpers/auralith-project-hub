import { randomUUID } from "node:crypto";

import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  backgroundJobs,
  notifications,
  outboxEvents,
  projectQuickFilters,
  projectRoleGrants,
  savedFilters,
  workflowStatuses,
  workflows,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import { addComment, deleteComment } from "@/modules/comments/comments";
import {
  copyFilter,
  getQuickFilterSettings,
  getSavedFilter,
  listSavedFilters,
  saveFilter,
  setFilterShares,
  setQuickFilters,
  updateFilter,
} from "@/modules/filters/saved-filters";
import { setItemWatch } from "@/modules/notifications/watching";
import { getSettings, updateSettings } from "@/modules/organization/settings";
import { anonymizeUser, deactivateUser } from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";
import { SEARCH_REBUILD_JOB } from "@/modules/search/entries";
import { quickFind, searchItems, type SearchInput } from "@/modules/search/item-search";
import { BULK_EDIT_JOB, cancelBulkEdit, getBulkEdit, getBulkEditOptions, startBulkEdit } from "@/workflows/bulk-edit";

import { actorFor, auditOf, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { deliverNotices, storedNotices } from "../../helpers/notifications";
import { getTestOrganizationId } from "../../helpers/organization";
import { createGroupRow, createProjectRow, createSbuRow, grantRole, priorityId } from "../../helpers/projects";

// Search, filters and bulk edit (Phase 14, areas 4.5 and 8) against PostgreSQL.

const db = () => getDatabase();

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

/** The keys a search returns, in order, or its problem. */
async function keys(actor: Actor, input: SearchInput): Promise<string[]> {
  const result = await searchItems(db(), actor, input);
  if (result.outcome === "error") throw new Error(result.problem.message);
  return result.rows.map((row) => row.key);
}

async function problemOf(actor: Actor, text: string): Promise<string> {
  const result = await searchItems(db(), actor, { text });
  if (result.outcome !== "error") throw new Error(`"${text}" ran`);
  return result.problem.message;
}

async function statusIn(projectId: string, category: "todo" | "in_progress" | "done") {
  const [row] = await db()
    .select({ id: workflowStatuses.id, name: workflowStatuses.name })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(and(eq(workflows.projectId, projectId), eq(workflowStatuses.category, category), sql`${workflowStatuses.removedAt} is null`));
  return row;
}

async function itemRow(itemId: string) {
  const [row] = await db().select().from(workItems).where(eq(workItems.id, itemId));
  return row;
}

async function runBulk() {
  await runJobs(db(), jobKinds, { kinds: [BULK_EDIT_JOB], limit: 20, maxMilliseconds: 60_000, maxBatches: 100 });
}

let lead: Person;
let ana: Person;
let ben: Person;
let stranger: Person;
let orgAdmin: Person;
let sbuId: string;
let projectA: { id: string; key: string };
let projectB: { id: string; key: string };
let projectD: { id: string; key: string };
const started = new Date();

beforeAll(async () => {
  lead = await person({ name: "Lea Lead" });
  ana = await person({ name: "Ana Ames" });
  ben = await person({ name: "Ben Bauer" });
  stranger = await person({ name: "Stan Stranger" });
  orgAdmin = await person({ admin: true, name: "Org Admin" });
  sbuId = (await createSbuRow([ana.user, ben.user], [lead.user])).id;
  projectA = await createProjectRow(sbuId, lead.user);
  projectB = await createProjectRow(sbuId, lead.user);
  projectD = await createProjectRow(sbuId, lead.user);
  for (const project of [projectA, projectB, projectD]) {
    await grantRole(project.id, { type: "user", id: lead.user.id }, "administrator");
  }
  await grantRole(projectA.id, { type: "user", id: ana.user.id }, "member");
  await grantRole(projectA.id, { type: "user", id: ben.user.id }, "member");
  await grantRole(projectB.id, { type: "user", id: ana.user.id }, "viewer");
});

describe("full-text search (8.1, D9 to D12)", () => {
  it("finds words in summaries, descriptions, labels and comments, stemmed, ranking the summary first", async () => {
    const inSummary = await createTestItem(lead.actor, projectA.id, { summary: "Gizmo login fails" });
    const inDescription = await createTestItem(lead.actor, projectA.id, {
      summary: "Unrelated",
      description: paragraphDoc("The gizmo stopped"),
    });
    const inLabels = await createTestItem(lead.actor, projectA.id, { summary: "Labelled", labels: ["gizmos"] });
    const inComment = await createTestItem(lead.actor, projectA.id, { summary: "Commented" });
    const comment = await addComment(db(), lead.actor, {
      itemId: inComment.itemId,
      replyToId: null,
      body: paragraphDoc("A walrus appeared"),
      requestKey: randomUUID(),
    });

    const gizmo = await keys(ana.actor, { text: `project = ${projectA.key} and text ~ gizmo` });
    expect(gizmo[0]).toBe(inSummary.key);
    expect(new Set(gizmo)).toEqual(new Set([inSummary.key, inDescription.key, inLabels.key]));
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and text ~ failing` })).toEqual([inSummary.key]);
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and summary ~ gizmo` })).toEqual([inSummary.key]);
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and comment ~ walrus` })).toEqual([inComment.key]);
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and text ~ walrus` })).toEqual([inComment.key]);

    await deleteComment(db(), lead.actor, { commentId: comment.commentId });
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and text ~ walrus` })).toEqual([]);
  });

  it("finds an item by its key in quick find, only where the reader can view it", async () => {
    const item = await createTestItem(lead.actor, projectA.id, { summary: "Quokka habitat survey" });
    expect((await quickFind(db(), ana.actor, item.key)).exact?.key).toBe(item.key);
    expect((await quickFind(db(), ana.actor, "quokka hab")).items.map((row) => row.key)).toContain(item.key);
    const hidden = await quickFind(db(), stranger.actor, item.key);
    expect(hidden.exact).toBeNull();
    expect((await quickFind(db(), stranger.actor, "quokka hab")).items).toEqual([]);
  });

  it("rebuilds the index when the search language changes, and audits it", async () => {
    const item = await createTestItem(lead.actor, projectA.id, { summary: "Printer jams constantly" });
    const text = `project = ${projectA.key} and text ~ jamming`;
    expect(await keys(ana.actor, { text })).toEqual([item.key]);

    const settings = await getSettings(db(), orgAdmin.actor);
    expect(settings.searchLanguage).toBe("english");
    const base = { name: settings.name, requireTwoStep: settings.requireTwoStep };
    try {
      await updateSettings(db(), orgAdmin.actor, { ...base, searchLanguage: "simple", expectedVersion: settings.version });
      const queued = await db()
        .select({ id: backgroundJobs.id })
        .from(backgroundJobs)
        .where(and(eq(backgroundJobs.kind, SEARCH_REBUILD_JOB), eq(backgroundJobs.status, "queued")));
      expect(queued.length).toBeGreaterThan(0);
      expect(await auditOf(await getTestOrganizationId())).toContain("organization.search-language-changed");

      await runJobs(db(), jobKinds, { kinds: [SEARCH_REBUILD_JOB], limit: 10, maxMilliseconds: 120_000, maxBatches: 10_000 });
      // Without stemming, only the word as written matches.
      expect(await keys(ana.actor, { text })).toEqual([]);
      expect(await keys(ana.actor, { text: `project = ${projectA.key} and text ~ jams` })).toEqual([item.key]);
    } finally {
      const now = await getSettings(db(), orgAdmin.actor);
      if (now.searchLanguage !== "english") {
        await updateSettings(db(), orgAdmin.actor, { ...base, searchLanguage: "english", expectedVersion: now.version });
      }
      await runJobs(db(), jobKinds, { kinds: [SEARCH_REBUILD_JOB], limit: 10, maxMilliseconds: 120_000, maxBatches: 10_000 });
    }
    expect(await keys(ana.actor, { text })).toEqual([item.key]);
  }, 300_000);
});

describe("the filter language on PostgreSQL (8.2, D1 to D8)", () => {
  it("treats any text as a value, never as SQL", async () => {
    await createTestItem(lead.actor, projectA.id, { summary: "Plain" });
    const nasty = `'; drop table work_items; --`;
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and summary ~ "${nasty}"` })).toEqual([]);
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and label = "${nasty}"` })).toEqual([]);
    expect(await keys(ana.actor, { text: `project = ${projectA.key} and "x') or 1=1 --" is empty` }).catch((e: Error) => e.message)).toContain(
      "Unknown field",
    );
    const [{ total }] = await db().execute<{ total: number }>(sql`select count(*)::int as total from work_items`);
    expect(total).toBeGreaterThan(0);
  });

  it("filters by fields, combines and, or and not, and sorts", async () => {
    const high = await priorityId("High");
    const low = await priorityId("Low");
    const tag = `t${randomUUID().slice(0, 6)}`;
    const one = await createTestItem(lead.actor, projectA.id, { summary: "One", priorityId: high, labels: [tag], dueDate: "2027-01-10" });
    const two = await createTestItem(lead.actor, projectA.id, { summary: "Two", priorityId: low, labels: [tag], assigneeUserId: ana.user.id });
    const three = await createTestItem(lead.actor, projectA.id, { summary: "Three", priorityId: low, labels: [tag, "x"] });

    const base = `project = ${projectA.key} and label = ${tag}`;
    expect(await keys(ana.actor, { text: `${base} and priority = High` })).toEqual([one.key]);
    expect(await keys(ana.actor, { text: `${base} and assignee = me` })).toEqual([two.key]);
    expect(new Set(await keys(ana.actor, { text: `${base} and (assignee = me or due is not empty)` }))).toEqual(new Set([one.key, two.key]));
    expect(await keys(ana.actor, { text: `${base} and not label = x and due is empty` })).toEqual([two.key]);
    expect(await keys(ana.actor, { text: `${base} and due < 2027-02-01` })).toEqual([one.key]);
    expect(await keys(ana.actor, { text: `${base} order by summary` })).toEqual([one.key, three.key, two.key]);
    expect(await keys(ana.actor, { text: `${base} order by summary desc` })).toEqual([two.key, three.key, one.key]);
  });

  it("says the same for a project the reader can't view as for one that doesn't exist", async () => {
    const hidden = await problemOf(stranger.actor, `project = ${projectA.key}`);
    const missing = await problemOf(stranger.actor, "project = ZZZZZZZZZQ");
    expect(hidden.replace(projectA.key, "KEY")).toBe(missing.replace("ZZZZZZZZZQ", "KEY"));
    const hiddenItem = await createTestItem(lead.actor, projectD.id);
    const hiddenParent = await problemOf(ana.actor, `parent = ${hiddenItem.key}`).catch(() => "ran");
    const missingParent = await problemOf(ana.actor, `parent = ${projectD.key}-999999`).catch(() => "ran");
    expect(hiddenParent.replace(hiddenItem.key, "KEY")).toBe(missingParent.replace(`${projectD.key}-999999`, "KEY"));
  });

  it("counts and pages only the items the reader can view", async () => {
    const tag = `p${randomUUID().slice(0, 6)}`;
    for (let i = 0; i < 3; i += 1) await createTestItem(lead.actor, projectA.id, { labels: [tag] });
    await createTestItem(lead.actor, projectD.id, { labels: [tag] });
    const leadView = await searchItems(db(), lead.actor, { text: `label = ${tag}` });
    const anaView = await searchItems(db(), ana.actor, { text: `label = ${tag}` });
    expect(leadView.outcome === "ok" && leadView.total).toBe(4);
    expect(anaView.outcome === "ok" && anaView.total).toBe(3);
    const strangerView = await searchItems(db(), stranger.actor, { text: `label = ${tag}` });
    expect(strangerView.outcome === "ok" && strangerView.total).toBe(0);
  });
});

describe("saved filters and sharing (8.4, D19 to D21, C4)", () => {
  it("keeps names unique per person, case-insensitively, and up to 200 filters", async () => {
    const owner = await person();
    await saveFilter(db(), owner.actor, { name: "My bugs", query: "assignee = me", columns: [] });
    expect(await code(() => saveFilter(db(), owner.actor, { name: "my BUGS", query: "", columns: [] }))).toBe("conflict");
    expect(await code(() => saveFilter(db(), owner.actor, { name: "   ", query: "", columns: [] }))).toBe("validation_failed");
    const organizationId = await getTestOrganizationId();
    await db()
      .insert(savedFilters)
      .values(Array.from({ length: 198 }, (_, i) => ({ organizationId, ownerUserId: owner.user.id, name: `Bulk ${i}`, query: "" })));
    await saveFilter(db(), owner.actor, { name: "The last", query: "", columns: [] });
    expect(await code(() => saveFilter(db(), owner.actor, { name: "One too many", query: "", columns: [] }))).toBe("conflict");
    // Another person's names don't clash.
    await saveFilter(db(), ana.actor, { name: `My bugs ${randomUUID().slice(0, 4)}`, query: "", columns: [] });
  });

  it("refuses a filter with a mistake, and changes only with the version shown", async () => {
    await expect(saveFilter(db(), ana.actor, { name: "Broken", query: "status =", columns: [] })).rejects.toThrow();
    const id = await saveFilter(db(), ana.actor, { name: `Mine ${randomUUID().slice(0, 4)}`, query: "assignee = me", columns: ["key"] });
    const saved = await getSavedFilter(db(), ana.actor, id);
    await updateFilter(db(), ana.actor, { filterId: id, name: saved.name, query: "assignee is empty", columns: [], expectedVersion: saved.version });
    expect(
      await code(() => updateFilter(db(), ana.actor, { filterId: id, name: saved.name, query: "", columns: [], expectedVersion: saved.version })),
    ).toBe("conflict");
    expect(await code(() => updateFilter(db(), ben.actor, { filterId: id, name: "x", query: "", columns: [], expectedVersion: saved.version + 1 }))).toBe(
      "not_found",
    );
  });

  it("shares only with groups, SBUs and projects the owner belongs to, and readers see it under their own access", async () => {
    const id = await saveFilter(db(), ana.actor, { name: `Shared ${randomUUID().slice(0, 4)}`, query: `project = ${projectA.key}`, columns: [] });
    const outside = await createGroupRow(sbuId, [ben.user]);
    // An organization-wide group: an SBU's group counts only for the SBU's members.
    const inside = await createGroupRow(null, [ana.user, stranger.user]);
    const shares = (input: { groupIds?: string[]; sbuIds?: string[]; projectIds?: string[] }, version: number) =>
      setFilterShares(db(), ana.actor, { filterId: id, groupIds: [], sbuIds: [], projectIds: [], expectedVersion: version, ...input });

    expect(await code(() => shares({ groupIds: [outside.id] }, 1))).toBe("validation_failed");
    expect(await code(() => shares({ projectIds: [projectD.id] }, 1))).toBe("validation_failed");
    await shares({ groupIds: [inside.id], projectIds: [projectA.id], sbuIds: [sbuId] }, 1);

    expect((await listSavedFilters(db(), ben.actor)).shared.map((f) => f.id)).toContain(id);
    // The stranger is in the group but can't view the project the filter names (C4).
    const seen = await getSavedFilter(db(), stranger.actor, id);
    expect(seen.query).toBeNull();
    expect(await keys(stranger.actor, { filterId: id })).toEqual([]);
    expect(await code(() => copyFilter(db(), stranger.actor, { filterId: id, name: "Copied" }))).toBe("forbidden");
    // Ben can view it all, so may copy it.
    const copy = await copyFilter(db(), ben.actor, { filterId: id, name: `Copied ${randomUUID().slice(0, 4)}` });
    expect((await getSavedFilter(db(), ben.actor, copy)).mine).toBe(true);

    const lonely = await person();
    expect(await code(() => getSavedFilter(db(), lonely.actor, id))).toBe("not_found");
    expect(await code(() => getSavedFilter(db(), lonely.actor, randomUUID()))).toBe("not_found");
  });

  it("runs someone else's filter leniently: names the reader can't see match nothing", async () => {
    const visible = await createTestItem(lead.actor, projectA.id, { labels: ["lenient"] });
    await createTestItem(lead.actor, projectD.id, { labels: ["lenient"] });
    const id = await saveFilter(db(), lead.actor, {
      name: `Lenient ${randomUUID().slice(0, 4)}`,
      query: `label = lenient and project in (${projectA.key}, ${projectD.key})`,
      columns: [],
    });
    await setFilterShares(db(), lead.actor, { filterId: id, groupIds: [], sbuIds: [sbuId], projectIds: [], expectedVersion: 1 });
    const result = await searchItems(db(), ana.actor, { filterId: id });
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;
    expect(result.rows.map((row) => row.key)).toEqual([visible.key]);
    expect(result.hiddenReferences).toBe(true);
    expect((await getSavedFilter(db(), ana.actor, id)).query).toBeNull();
    // Typed by the reader, the hidden name is a mistake like a missing one.
    expect(await problemOf(ana.actor, `project = ${projectD.key}`)).toContain(projectD.key);
  });

  it("deletes a person's filters when they are anonymized", async () => {
    const leaver = await person();
    const id = await saveFilter(db(), leaver.actor, { name: "Leaving", query: "", columns: [] });
    await deactivateUser(db(), orgAdmin.actor, leaver.user.id);
    await anonymizeUser(db(), orgAdmin.actor, leaver.user.id);
    expect(await db().select().from(savedFilters).where(eq(savedFilters.id, id))).toEqual([]);
  });
});

describe("quick filters (4.5, D22)", () => {
  it("offers only filters shared with the project, and drops one when it stops being shared", async () => {
    const id = await saveFilter(db(), lead.actor, { name: `Quick ${randomUUID().slice(0, 4)}`, query: "label = quick", columns: [] });
    expect(await code(() => setQuickFilters(db(), lead.actor, { projectId: projectA.id, filterIds: [id] }))).toBe("validation_failed");
    await setFilterShares(db(), lead.actor, { filterId: id, groupIds: [], sbuIds: [], projectIds: [projectA.id], expectedVersion: 1 });
    expect(await code(() => setQuickFilters(db(), ana.actor, { projectId: projectA.id, filterIds: [id] }))).toBe("forbidden");
    await setQuickFilters(db(), lead.actor, { projectId: projectA.id, filterIds: [id] });
    expect((await getQuickFilterSettings(db(), lead.actor, projectA.key)).chosen).toEqual([id]);

    await setFilterShares(db(), lead.actor, { filterId: id, groupIds: [], sbuIds: [], projectIds: [], expectedVersion: 2 });
    expect(await db().select().from(projectQuickFilters).where(eq(projectQuickFilters.filterId, id))).toEqual([]);
  });
});

describe("bulk edit (8.6, D25 to D31, C5)", () => {
  it("changes what it may, skips the rest with a reason, and tells each person once", async () => {
    const high = await priorityId("High");
    const a1 = await createTestItem(lead.actor, projectA.id, { description: paragraphDoc("zebrasecret description") });
    const a2 = await createTestItem(lead.actor, projectA.id);
    const b1 = await createTestItem(lead.actor, projectB.id);
    await setItemWatch(db(), ben.actor, { itemId: a1.itemId, watching: true });
    await setItemWatch(db(), ben.actor, { itemId: a2.itemId, watching: true });
    await deliverNotices();
    const before = (await storedNotices(ben.user.id)).length;
    const versionBefore = (await itemRow(a1.itemId)).version;

    const requestKey = randomUUID();
    const input = {
      itemIds: [a1.itemId, a2.itemId, b1.itemId],
      text: "",
      changes: [
        { field: "priority", value: high },
        { field: "labels-add", value: ["bulk"] },
      ],
      requestKey,
    };
    const { jobId } = await startBulkEdit(db(), ana.actor, input);
    expect((await startBulkEdit(db(), ana.actor, input)).jobId).toBe(jobId);
    expect(await code(() => startBulkEdit(db(), ana.actor, { ...input, requestKey: randomUUID() }))).toBe("conflict");
    expect(await code(() => getBulkEdit(db(), ben.actor, jobId))).toBe("not_found");
    expect(await auditOf(jobId)).toEqual(["items.bulk-edit-started"]);

    await runBulk();
    const done = await getBulkEdit(db(), ana.actor, jobId);
    expect(done).toMatchObject({ status: "succeeded", total: 3, changed: 2, skipped: 1, hiddenSkipped: 0, fields: ["priority", "labels"] });
    expect(done.skippedItems).toEqual([expect.objectContaining({ key: b1.key, reason: "not-allowed" })]);

    const after = await itemRow(a1.itemId);
    expect(after.priorityId).toBe(high);
    expect(after.version).toBeGreaterThan(versionBefore);
    expect((await itemRow(b1.itemId)).priorityId).not.toBe(high);
    const history = await db()
      .select({ field: workItemHistory.field })
      .from(workItemHistory)
      .where(and(eq(workItemHistory.itemId, a1.itemId), eq(workItemHistory.actorUserId, ana.user.id)));
    expect(history.map((row) => row.field).sort()).toEqual(["labels", "priority"]);

    await deliverNotices();
    const notices = (await storedNotices(ben.user.id)).slice(before);
    expect(notices.map((notice) => notice.kind)).toEqual(["bulk_changed"]);
    expect(notices[0].bulkJobId).toBe(jobId);
    expect((await storedNotices(ana.user.id)).filter((notice) => notice.bulkJobId === jobId)).toEqual([]);
    expect(new Set(await keys(ben.actor, { bulkJobId: jobId }))).toEqual(new Set([a1.key, a2.key]));
  });

  it("takes every result of a filter, moves them through the workflow, and counts items that become hidden", async () => {
    const tag = `bulk${randomUUID().slice(0, 6)}`;
    const projectC = await createProjectRow(sbuId, lead.user);
    await grantRole(projectC.id, { type: "user", id: lead.user.id }, "administrator");
    await grantRole(projectC.id, { type: "user", id: ana.user.id }, "member");
    const c1 = await createTestItem(lead.actor, projectC.id, { labels: [tag] });
    const c2 = await createTestItem(lead.actor, projectC.id, { labels: [tag] });
    const target = await statusIn(projectC.id, "in_progress");
    const text = `project = ${projectC.key} and label = ${tag} and summary !~ "quokkafilter"`;

    const options = await getBulkEditOptions(db(), ana.actor, { itemIds: null, text });
    expect(options.count).toBe(2);
    expect(options.statuses.map((status) => status.id)).toContain(target.id);

    const { jobId } = await startBulkEdit(db(), ana.actor, {
      itemIds: null,
      text,
      changes: [{ field: "transition", toStatusId: target.id, resolutionId: null }],
      requestKey: randomUUID(),
    });
    expect(await code(() => startBulkEdit(db(), ana.actor, { itemIds: null, text: "status =", changes: [{ field: "priority", value: randomUUID() }], requestKey: randomUUID() }))).toBe(
      "conflict",
    );
    await runBulk();
    expect(await getBulkEdit(db(), ana.actor, jobId)).toMatchObject({ changed: 2, skipped: 0 });
    expect((await itemRow(c1.itemId)).statusId).toBe(target.id);
    expect((await itemRow(c2.itemId)).statusId).toBe(target.id);

    // Ana loses the project after starting: its items are skipped, and counted without keys.
    const { jobId: second } = await startBulkEdit(db(), ana.actor, {
      itemIds: [c1.itemId],
      text: "",
      changes: [{ field: "labels-add", value: ["late"] }],
      requestKey: randomUUID(),
    });
    await db()
      .delete(projectRoleGrants)
      .where(and(eq(projectRoleGrants.projectId, projectC.id), eq(projectRoleGrants.userId, ana.user.id)));
    await runBulk();
    expect(await getBulkEdit(db(), ana.actor, second)).toMatchObject({ changed: 0, skipped: 1, hiddenSkipped: 1, skippedItems: [] });
  });

  it("refuses bad changes, a mistake in the text, and items the person can't view", async () => {
    const a1 = await createTestItem(lead.actor, projectA.id);
    const b1 = await createTestItem(lead.actor, projectB.id);
    const hidden = await createTestItem(lead.actor, projectD.id);
    const start = (input: Partial<Parameters<typeof startBulkEdit>[2]>) =>
      code(() => startBulkEdit(db(), ana.actor, { itemIds: [a1.itemId], text: "", changes: [{ field: "priority", value: randomUUID() }], requestKey: randomUUID(), ...input }));
    expect(await start({})).toBe("validation_failed");
    expect(await start({ changes: [] })).toBe("validation_failed");
    expect(await start({ changes: [{ field: "description", value: "x" }] })).toBe("validation_failed");
    const target = await statusIn(projectA.id, "done");
    expect(await start({ itemIds: [a1.itemId, b1.itemId], changes: [{ field: "transition", toStatusId: target.id, resolutionId: null }] })).toBe(
      "validation_failed",
    );
    expect(await start({ itemIds: null, text: "status =" })).toBe("validation_failed");
    expect(await start({ itemIds: [hidden.itemId], changes: [{ field: "labels-add", value: ["x"] }] })).toBe("validation_failed");
    expect(await code(() => startBulkEdit(db(), null, { itemIds: [a1.itemId], text: "", changes: [], requestKey: randomUUID() }))).toBe(
      "unauthenticated",
    );
    expect((await getBulkEditOptions(db(), ana.actor, { itemIds: [hidden.itemId, a1.itemId], text: "" })).count).toBe(1);
  });

  it("cancels a waiting bulk edit, changing nothing", async () => {
    const item = await createTestItem(lead.actor, projectA.id);
    const { jobId } = await startBulkEdit(db(), ana.actor, {
      itemIds: [item.itemId],
      text: "",
      changes: [{ field: "labels-add", value: ["cancelled"] }],
      requestKey: randomUUID(),
    });
    expect(await code(() => cancelBulkEdit(db(), ben.actor, jobId))).toBe("not_found");
    await cancelBulkEdit(db(), ana.actor, jobId);
    await runBulk();
    expect(await getBulkEdit(db(), ana.actor, jobId)).toMatchObject({ status: "cancelled", changed: 0, cancelRequested: true });
    expect(
      await db().execute(sql`select 1 from work_item_labels where item_id = ${item.itemId} and label = 'cancelled'`),
    ).toHaveLength(0);
  });
});

describe("no text in records (CLAUDE.md, D33)", () => {
  it("keeps filter text, descriptions and comments out of audit rows, the outbox, jobs and notices", async () => {
    const words = ["zebrasecret", "quokkafilter", "walrus"];
    const since = started;
    const tables = [
      db().select({ row: sql<string>`${auditEvents}::text` }).from(auditEvents).where(gte(auditEvents.occurredAt, since)),
      db().select({ row: sql<string>`${outboxEvents}::text` }).from(outboxEvents).where(gte(outboxEvents.createdAt, since)),
      db()
        .select({ row: sql<string>`${backgroundJobs}::text` })
        .from(backgroundJobs)
        .where(and(gte(backgroundJobs.createdAt, since), inArray(backgroundJobs.kind, [BULK_EDIT_JOB, SEARCH_REBUILD_JOB]))),
      db().select({ row: sql<string>`${notifications}::text` }).from(notifications).where(gte(notifications.createdAt, since)),
    ];
    for (const query of tables) {
      const rows = await query;
      for (const { row } of rows) {
        for (const word of words) expect(row).not.toContain(word);
      }
    }
  });
});
