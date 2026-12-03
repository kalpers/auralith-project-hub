import { randomUUID } from "node:crypto";

import { getDatabase } from "../../src/db";
import type { Actor } from "../../src/modules/permissions/authorize";
import { createItem, type CreateItemInput } from "../../src/modules/work-items/work-items";
import { builtInTypeId, priorityId } from "./projects";

/** Creates an item through the command, as `actor`, with plain defaults. */
export async function createTestItem(
  actor: Actor,
  projectId: string,
  overrides: Partial<CreateItemInput> = {},
) {
  return createItem(getDatabase(), actor, {
    projectId,
    itemTypeId: await builtInTypeId(overrides.parentId ? "subtask" : "task"),
    summary: `Item ${randomUUID().slice(0, 8)}`,
    description: null,
    priorityId: await priorityId(),
    assigneeUserId: null,
    labels: [],
    dueDate: null,
    parentId: null,
    restriction: null,
    requestKey: randomUUID(),
    ...overrides,
  });
}

/** A one-paragraph description. */
export function paragraphDoc(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}
