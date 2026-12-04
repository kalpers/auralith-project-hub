"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, runCall, text } from "@/http/run-action";
import { FIELD_TYPES, MAX_CARD_FIELDS, MAX_FIELDS_PER_TYPE, MAX_OPTIONS } from "@/modules/fields/field-rules";
import { findFieldPeople, setItemFieldValue, type FieldValueSaveResult } from "@/modules/fields/field-values";
import { changeField, createField, saveFieldOptions, setFieldRetired } from "@/modules/fields/fields";
import { setBoardCardFields, setProjectTypeFields } from "@/modules/fields/project-fields";

const uuid = z.uuid();
const id = (form: FormData, name: string) => uuid.parse(text(form, name));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));

function refresh(): void {
  revalidatePath("/", "layout");
}

/** Saves one custom field of an item; a conflict returns the current value (Phase 10 D9). */
export async function saveCustomFieldAction(input: {
  itemId: string;
  fieldId: string;
  shown: unknown;
  value: unknown;
}) {
  return runCall<FieldValueSaveResult>(
    async (actor) => {
      const result = await setItemFieldValue(getDatabase(), actor, {
        itemId: uuid.parse(input.itemId),
        fieldId: uuid.parse(input.fieldId),
        shown: input.shown,
        value: input.value,
      });
      if (result.outcome === "saved") refresh();
      return result;
    },
    {
      validation_failed:
        "Check the value: it must suit the field, a required field can't be emptied, and people must be able to see the item.",
    },
  );
}

/** People a person field may name (Phase 10 D8). */
export async function findFieldPeopleAction(input: { projectId: string; itemId?: string; query: string }) {
  return runCall((actor) =>
    findFieldPeople(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      itemId: input.itemId ? uuid.parse(input.itemId) : undefined,
      query: z.string().max(100).parse(input.query),
    }),
  );
}

const fieldMessages = {
  conflict: "Another field has this name, or this field was changed elsewhere. Reload and try again.",
  validation_failed:
    "Give a name of up to 40 characters and help text of up to 200, on one line. Option names are up to 60 characters and different from each other. An organization can have up to 200 fields.",
};

/** Organization admins add custom fields (7.2, Phase 10 D1, D2). */
export async function createFieldAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const options = text(form, "options")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    await createField(getDatabase(), actor, {
      name: text(form, "name"),
      type: z.enum(FIELD_TYPES).parse(text(form, "type")),
      help: text(form, "help"),
      options,
    });
    refresh();
    return { message: "Field added. Project administrators can now use it." };
  }, fieldMessages);
}

export async function changeFieldAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await changeField(getDatabase(), actor, {
      fieldId: id(form, "fieldId"),
      name: text(form, "name"),
      help: text(form, "help"),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Saved." };
  }, fieldMessages);
}

export async function setFieldRetiredAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const retired = text(form, "retired") === "true";
    await setFieldRetired(getDatabase(), actor, {
      fieldId: id(form, "fieldId"),
      retired,
      expectedVersion: version(form),
    });
    refresh();
    return {
      message: retired
        ? "Retired. It has left every project; its values are kept."
        : "Restored to the projects that used it.",
    };
  }, fieldMessages);
}

const optionList = z
  .array(z.strictObject({ id: uuid.nullable(), name: z.string().max(200), retired: z.boolean() }))
  .max(MAX_OPTIONS);

/** A choice field's options, in order (Phase 10 D3). */
export async function saveFieldOptionsAction(input: { fieldId: string; version: number; options: unknown }) {
  return runCall(
    async (actor) => {
      await saveFieldOptions(getDatabase(), actor, {
        fieldId: uuid.parse(input.fieldId),
        expectedVersion: z.number().int().positive().parse(input.version),
        options: optionList.parse(input.options),
      });
      refresh();
      return null;
    },
    {
      conflict: "This field was changed elsewhere. Reload and try again.",
      validation_failed: "Give every option a name of up to 60 characters, each different, at most 100.",
    },
  );
}

const setup = z.array(z.strictObject({ fieldId: uuid, required: z.boolean() })).max(MAX_FIELDS_PER_TYPE + 1);

/** The fields one item type uses in a project (7.2, 7.3, Phase 10 D12). */
export async function setProjectTypeFieldsAction(input: {
  projectId: string;
  itemTypeId: string;
  shown: unknown;
  fields: unknown;
}) {
  return runCall(
    async (actor) => {
      await setProjectTypeFields(getDatabase(), actor, {
        projectId: uuid.parse(input.projectId),
        itemTypeId: uuid.parse(input.itemTypeId),
        shown: setup.parse(input.shown),
        fields: setup.parse(input.fields),
      });
      refresh();
      return null;
    },
    {
      conflict: "Someone else changed this type's fields. Reload to see their change.",
      validation_failed: `Use each field once, at most ${MAX_FIELDS_PER_TYPE}. A checkbox can't be required.`,
    },
  );
}

/** Up to three custom fields on a board's cards (Phase 10 D16). */
export async function setBoardCardFieldsAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const chosen = form
        .getAll("fieldId")
        .map((value) => (typeof value === "string" ? value : ""))
        .filter(Boolean);
      await setBoardCardFields(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        shown: z.array(uuid).max(MAX_CARD_FIELDS).parse(form.getAll("shownId")),
        fieldIds: z.array(uuid).max(MAX_CARD_FIELDS).parse(chosen),
      });
      refresh();
      return { message: "Saved. Open boards show the change now." };
    },
    {
      conflict: "Someone else changed the card fields. Reload to see their change.",
      validation_failed: "Choose each field once, from the fields this project uses.",
    },
  );
}
