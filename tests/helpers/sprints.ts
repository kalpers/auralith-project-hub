import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import { getDatabase } from "../../src/db";
import { sprints } from "../../src/db/schema";
import type { Actor } from "../../src/modules/permissions/authorize";
import { createSprint, startSprint } from "../../src/modules/sprints/sprints";
import { planItems } from "../../src/workflows/plan-items";

/** A sprint's current version. */
export async function sprintVersion(sprintId: string): Promise<number> {
  const [row] = await getDatabase().select({ version: sprints.version }).from(sprints).where(eq(sprints.id, sprintId));
  return row.version;
}

/** Plans items into a sprint through the command, keeping their places. */
export async function planInto(actor: Actor, sprintId: string | null, itemIds: string[]) {
  return planItems(getDatabase(), actor, { itemIds, sprintId, position: null, requestKey: randomUUID() });
}

/** Starts a planned sprint for two weeks from today. */
export async function startTestSprint(actor: Actor, sprintId: string, name = "Sprint") {
  const start = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return startSprint(getDatabase(), actor, {
    sprintId,
    expectedVersion: await sprintVersion(sprintId),
    details: { name, goal: "", startDate: start, endDate: end },
    requestKey: randomUUID(),
  });
}

/**
 * Creates a sprint in a Scrum project, plans the items into it and starts it, as `actor`, who needs
 * "manage sprints" and "edit items". Gives the sprint's id.
 */
export async function runningSprint(actor: Actor, projectId: string, itemIds: string[] = []): Promise<string> {
  const { sprintId } = await createSprint(getDatabase(), actor, { projectId, name: null });
  if (itemIds.length > 0) await planInto(actor, sprintId, itemIds);
  await startTestSprint(actor, sprintId);
  return sprintId;
}
