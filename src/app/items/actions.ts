"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, runCall, text } from "@/http/run-action";
import { refusalMessage } from "@/http/transition-messages";
import { AppError } from "@/infrastructure/errors/app-error";
import {
  dismissAccessRequest,
  grantAccessRequest,
  requestItemAccess,
} from "@/modules/work-items/access-requests";
import {
  EDITABLE_FIELDS,
  ITEM_ICONS,
  ITEM_LEVELS,
  MAX_NOTE,
  normalizeTypeName,
  parseItemKey,
  splitLabels,
  type EditableField,
} from "@/modules/work-items/item-rules";
import { addChildToEpic, setItemEpic, type EpicSaveResult } from "@/modules/work-items/hierarchy";
import {
  changeItemType,
  createItemType,
  setProjectItemTypes,
} from "@/modules/work-items/item-types";
import {
  addItemLink,
  findLinkTargets,
  removeItemLink,
  type LinkResult,
} from "@/modules/work-items/links";
import {
  removeRestrictionAsAdmin,
  setItemRestriction,
} from "@/modules/work-items/restrictions";
import {
  createItem,
  findAssignees,
  findProjectPeople,
  suggestLabels,
  updateItemField,
  type FieldSaveResult,
} from "@/modules/work-items/work-items";
import { TransitionRefusedError, transitionItem } from "@/workflows/transition-item";

const uuid = z.uuid();
const id = (form: FormData, name: string) => uuid.parse(text(form, name));
const ids = (form: FormData, name: string) => z.array(uuid).max(200).parse(form.getAll(name));
const optionalId = (form: FormData, name: string) => {
  const value = text(form, name);
  return value ? uuid.parse(value) : null;
};
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));

/** Rich text sent by the editor as JSON. The server checks it against the schema (D14). */
function richText(form: FormData, name: string): unknown {
  const value = text(form, name);
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    throw new AppError("validation_failed");
  }
}

function refresh(): void {
  revalidatePath("/", "layout");
}

/** The create form's custom field values, sent as one JSON object by field ID. */
function customFields(form: FormData): Record<string, unknown> {
  const value = text(form, "customFields");
  if (!value) return {};
  try {
    return z.record(uuid, z.unknown()).parse(JSON.parse(value));
  } catch {
    throw new AppError("validation_failed");
  }
}

const checkFields = {
  validation_failed:
    "Check the fields: a summary is needed, labels are letters, digits, - _ and . only, the start date can't be after the due date, required fields must be filled, and the assignee and people chosen must be able to see the item.",
};

/** Creates an item or a subtask and opens it (2.1 to 2.5). The form's key makes a retry safe (D16). */
export async function createItemAction(_previous: ActionState, form: FormData) {
  let created: string | undefined;
  const state = await runAction(async (actor) => {
    const restrict = text(form, "restrict") === "on";
    const result = await createItem(getDatabase(), actor, {
      projectId: id(form, "projectId"),
      itemTypeId: id(form, "itemTypeId"),
      summary: text(form, "summary"),
      description: richText(form, "description"),
      priorityId: id(form, "priorityId"),
      assigneeUserId: optionalId(form, "assigneeUserId"),
      labels: splitLabels(text(form, "labels")),
      startDate: text(form, "startDate") || null,
      dueDate: text(form, "dueDate") || null,
      estimate: text(form, "estimate") || null,
      originalEstimate: text(form, "originalEstimate") || null,
      // A subtask's item, or the epic chosen for a new standard item (Phase 9 D6).
      parentId: optionalId(form, "parentId") ?? optionalId(form, "epicId"),
      // Custom fields as JSON by field ID; the server checks each against its type (Phase 10 D7).
      fields: customFields(form),
      restriction: restrict
        ? {
            userIds: [...new Set([actor?.userId ?? "", ...ids(form, "restrictUser")])],
            groupIds: [],
          }
        : null,
      // Files uploaded on the form, attached now (Phase 11 D18).
      attachmentIds: ids(form, "attachmentId"),
      // Phase 15 D19.
      components: ids(form, "componentId"),
      fixVersions: ids(form, "fixVersionId"),
      affectsVersions: ids(form, "affectsVersionId"),
      requestKey: id(form, "requestKey"),
    });
    created = result.key;
    refresh();
    return { message: `${result.key} created.` };
  }, checkFields);
  if (created) redirect(`/items/${created}`);
  return state;
}

/** Saves one field of an item; a conflict returns the current value (2.9, D15). */
export async function saveItemFieldAction(input: {
  itemId: string;
  field: EditableField;
  shown: unknown;
  value: unknown;
}) {
  return runCall<FieldSaveResult>(async (actor) => {
    const result = await updateItemField(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      field: z.enum(EDITABLE_FIELDS).parse(input.field),
      shown: input.shown,
      value: input.value,
    });
    if (result.outcome === "saved") refresh();
    return result;
  }, checkFields);
}

/** Sets, changes or clears a standard item's epic; a conflict returns the epic shown now (Phase 9 D3). */
export async function setItemEpicAction(input: {
  itemId: string;
  shownEpicId: string | null;
  epicId: string | null;
}) {
  return runCall<EpicSaveResult>(
    async (actor) => {
      const result = await setItemEpic(getDatabase(), actor, {
        itemId: uuid.parse(input.itemId),
        shownEpicId: input.shownEpicId === null ? null : uuid.parse(input.shownEpicId),
        epicId: input.epicId === null ? null : uuid.parse(input.epicId),
      });
      if (result.outcome === "saved") refresh();
      return result;
    },
    { validation_failed: "Choose an epic in this project. Only stories, tasks and bugs have one." },
  );
}

/** Adds an existing item, by key, to an epic from the epic's screen (Phase 9 D6). */
export async function addChildToEpicAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const key = parseItemKey(text(form, "childKey"));
      if (!key) throw new AppError("not_found");
      const { key: added } = await addChildToEpic(getDatabase(), actor, { epicId: id(form, "epicId"), child: key });
      refresh();
      return { message: `${added} added to this epic.` };
    },
    {
      validation_failed: "Only a story, task or bug in this project can join the epic.",
      forbidden: "You can't edit that item.",
    },
  );
}

/** Links two items (2.6, Phase 9 D9). */
export async function addItemLinkAction(input: {
  itemId: string;
  linkTypeId: string;
  otherItemId: string;
  outward: boolean;
}) {
  return runCall<LinkResult>(
    async (actor) => {
      const result = await addItemLink(getDatabase(), actor, {
        itemId: uuid.parse(input.itemId),
        linkTypeId: uuid.parse(input.linkTypeId),
        otherItemId: uuid.parse(input.otherItemId),
        outward: z.boolean().parse(input.outward),
      });
      if (result.outcome === "linked") refresh();
      return result;
    },
    { validation_failed: "Choose a kind of link and another item." },
  );
}

export async function removeItemLinkAction(input: { itemId: string; linkId: string }) {
  return runCall(async (actor) => {
    await removeItemLink(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      linkId: uuid.parse(input.linkId),
    });
    refresh();
    return null;
  });
}

const query = z.string().max(100);

/** Items to link to, by key or summary, only ones the person can view (Phase 9 D10). */
export async function findLinkTargetsAction(input: { itemId: string; query: string }) {
  return runCall((actor) =>
    findLinkTargets(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      query: query.parse(input.query),
    }),
  );
}

/** People who can be assigned, by name (D6, D7). */
export async function findAssigneesAction(input: {
  projectId: string;
  itemId?: string;
  query: string;
}) {
  return runCall((actor) =>
    findAssignees(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      itemId: input.itemId ? uuid.parse(input.itemId) : undefined,
      query: query.parse(input.query),
    }),
  );
}

/** People who can browse the project, by name, for mentions and restrictions (D7). */
export async function findProjectPeopleAction(input: { projectId: string; query: string }) {
  return runCall((actor) =>
    findProjectPeople(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      query: query.parse(input.query),
    }),
  );
}

/** Labels from items the reader can view (D5). */
export async function suggestLabelsAction(input: { projectId: string; prefix: string }) {
  return runCall((actor) =>
    suggestLabels(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      prefix: query.parse(input.prefix),
    }),
  );
}

/** Sets or changes an item's restriction (12.5, D23). */
export async function setRestrictionAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await setItemRestriction(getDatabase(), actor, {
        itemId: id(form, "itemId"),
        members: { userIds: ids(form, "userId"), groupIds: ids(form, "groupId") },
      });
      refresh();
      return { message: "Saved. Only the people and groups listed can see this item." };
    },
    {
      validation_failed:
        "Keep yourself in the list, and choose people who can browse the project (at most 100).",
    },
  );
}

export async function removeRestrictionAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await setItemRestriction(getDatabase(), actor, { itemId: id(form, "itemId"), members: null });
    refresh();
    return { message: "Restriction removed. Everyone who can browse the project can see it." };
  });
}

/** A project administrator removes a restriction without opening the item (12.6). */
export async function removeRestrictionAsAdminAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await removeRestrictionAsAdmin(getDatabase(), actor, {
      projectId: id(form, "projectId"),
      itemId: id(form, "itemId"),
    });
    refresh();
    return { message: "Restriction removed. The reporter has been told." };
  });
}

/** Always the same answer, whatever the address (D25). */
export async function requestAccessAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await requestItemAccess(getDatabase(), actor, {
        key: text(form, "key").slice(0, 40),
        note: text(form, "note"),
      });
      return {
        message:
          "If this item exists and you can't see it, the people who manage access have been asked.",
      };
    },
    { validation_failed: `Keep the note to ${MAX_NOTE} characters.` },
  );
}

export async function dismissAccessRequestAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await dismissAccessRequest(getDatabase(), actor, id(form, "requestId"));
    refresh();
    return { message: "Request dismissed." };
  });
}

export async function grantAccessRequestAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await grantAccessRequest(getDatabase(), actor, id(form, "requestId"));
      refresh();
      return { message: "Added to the restriction." };
    },
    { validation_failed: "This person can't browse the project. Ask a project administrator." },
  );
}

/** The types a project uses (D2). */
export async function setProjectItemTypesAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await setProjectItemTypes(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        itemTypeIds: ids(form, "itemTypeId"),
        expectedVersion: version(form),
      });
      refresh();
      return { message: "Saved." };
    },
    {
      validation_failed: "Keep at least one type that isn't a subtask type.",
      conflict: "The project was changed elsewhere. Reload and try again.",
    },
  );
}

function typeName(form: FormData): string {
  const name = normalizeTypeName(text(form, "name"));
  if (!name) throw new AppError("validation_failed");
  return name;
}

const typeMessages = {
  conflict: "Another type has this name, or this type was changed elsewhere.",
  validation_failed: "Give a name of up to 40 characters.",
};

/** Organization admins add item types (2.1, D1). */
export async function createItemTypeAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await createItemType(getDatabase(), actor, {
      name: typeName(form),
      icon: z.enum(ITEM_ICONS).parse(text(form, "icon")),
      level: z.enum(ITEM_LEVELS).parse(text(form, "level")),
    });
    refresh();
    return { message: "Type added. Projects can now turn it on." };
  }, typeMessages);
}

export async function changeItemTypeAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await changeItemType(getDatabase(), actor, {
      itemTypeId: id(form, "itemTypeId"),
      name: typeName(form),
      icon: z.enum(ITEM_ICONS).parse(text(form, "icon")),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Saved." };
  }, typeMessages);
}

export type TransitionResult =
  | { outcome: "moved" }
  | { outcome: "refused"; message: string; stale: boolean };

/** Why a move was refused, in words (3.5, Phase 6 D11). */
/** Moves an item through its workflow (3.5, 3.6, Phase 6 D11, D12). A refusal says why. */
export async function transitionItemAction(input: {
  itemId: string;
  shownStatusId: string;
  toStatusId: string;
  resolutionId: string | null;
  requestKey: string;
}) {
  return runCall<TransitionResult>(
    async (actor) => {
      try {
        await transitionItem(getDatabase(), actor, {
          itemId: uuid.parse(input.itemId),
          shownStatusId: uuid.parse(input.shownStatusId),
          toStatusId: uuid.parse(input.toStatusId),
          resolutionId: input.resolutionId === null ? null : uuid.parse(input.resolutionId),
          requestKey: uuid.parse(input.requestKey),
        });
      } catch (error) {
        if (error instanceof TransitionRefusedError) {
          return {
            outcome: "refused",
            message: refusalMessage(error),
            stale: error.refusal.reason === "stale",
          };
        }
        throw error;
      }
      refresh();
      return { outcome: "moved" };
    },
    { validation_failed: "Choose one of the resolutions offered." },
  );
}
