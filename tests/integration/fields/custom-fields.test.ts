import { randomUUID } from "node:crypto";

import { and, count, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  boardCardFields,
  customFieldOptions,
  customFields,
  projectItemTypeFields,
  workItemFieldValues,
  workItemHistory,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { getBoard } from "@/modules/boards/boards";
import { MAX_FIELDS, MAX_FIELDS_PER_TYPE, type FieldType, type TypeFieldSetup } from "@/modules/fields/field-rules";
import { findFieldPeople, setItemFieldValue } from "@/modules/fields/field-values";
import {
  changeField,
  createField,
  listFields,
  saveFieldOptions,
  setFieldRetired,
} from "@/modules/fields/fields";
import {
  getBoardCardFields,
  getProjectFieldSetup,
  setBoardCardFields,
  setProjectTypeFields,
} from "@/modules/fields/project-fields";
import type { Actor } from "@/modules/permissions/authorize";
import { getCreateItemOptions, getItem, listItemHistory, updateItemField } from "@/modules/work-items/work-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { getTestOrganizationId } from "../../helpers/organization";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

const db = () => getDatabase();

async function person(options: { admin?: boolean; name?: string } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}

type Person = Awaited<ReturnType<typeof person>>;
let orgAdmin: Person;
let projectAdmin: Person;
let member: Person;
let other: Person;
let viewer: Person;
let stranger: Person;
let sbuId: string;
let taskType: string;
let bugType: string;

beforeAll(async () => {
  orgAdmin = await person({ admin: true });
  projectAdmin = await person();
  member = await person({ name: "Mira Member" });
  other = await person({ name: "Otto Other" });
  viewer = await person({ name: "Vera Viewer" });
  stranger = await person({ name: "Stan Stranger" });
  sbuId = (await createSbuRow([member.user, other.user], [projectAdmin.user])).id;
  taskType = await builtInTypeId("task");
  bugType = await builtInTypeId("bug");
});

async function project(template: "scrum" | "kanban" = "kanban") {
  const row = await createProjectRow(sbuId, projectAdmin.user, template);
  await grantRole(row.id, { type: "user", id: projectAdmin.user.id }, "administrator");
  await grantRole(row.id, { type: "sbu", id: sbuId }, "member");
  await grantRole(row.id, { type: "user", id: viewer.user.id }, "viewer");
  return row;
}

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const uniqueName = (prefix = "Field") => `${prefix} ${randomUUID().slice(0, 8)}`;

async function field(type: FieldType, options?: string[], name = uniqueName(type)) {
  const { fieldId } = await createField(db(), orgAdmin.actor, { name, type, help: "", options });
  return fieldId;
}

async function versionOf(fieldId: string) {
  const [row] = await db().select({ version: customFields.version }).from(customFields).where(eq(customFields.id, fieldId));
  return row.version;
}

async function optionIds(fieldId: string) {
  const fields = await listFields(db(), orgAdmin.actor);
  return fields.find((candidate) => candidate.id === fieldId)!.options;
}

async function setupOf(projectId: string, itemTypeId: string): Promise<TypeFieldSetup> {
  const setup = await getProjectFieldSetup(db(), projectAdmin.actor, projectId);
  return setup.types.find((type) => type.id === itemTypeId)!.fields;
}

async function useFields(projectId: string, itemTypeId: string, fields: TypeFieldSetup) {
  await setProjectTypeFields(db(), projectAdmin.actor, {
    projectId,
    itemTypeId,
    shown: await setupOf(projectId, itemTypeId),
    fields,
  });
}

async function shownFields(actor: Actor, itemId: string) {
  const item = await getItem(db(), actor, { id: itemId });
  return Object.fromEntries(item.customFields.fields.map((entry) => [entry.id, entry.value]));
}

async function save(actor: Actor, itemId: string, fieldId: string, value: unknown) {
  const shown = (await shownFields(member.actor, itemId))[fieldId] ?? null;
  return setItemFieldValue(db(), actor, { itemId, fieldId, shown, value });
}

async function auditDetails(targetId: string) {
  return db()
    .select({ event: auditEvents.event, details: auditEvents.details })
    .from(auditEvents)
    .where(eq(auditEvents.targetId, targetId))
    .orderBy(auditEvents.occurredAt);
}

describe("field definitions (7.1, 7.2, C2, D1 to D5)", () => {
  it("only people with fields.manage create, change, retire and list fields", async () => {
    const fieldId = await field("short-text");
    for (const actor of [projectAdmin.actor, member.actor]) {
      expect(await code(() => listFields(db(), actor))).toBe("forbidden");
      expect(await code(() => createField(db(), actor, { name: uniqueName(), type: "number", help: "" }))).toBe(
        "forbidden",
      );
      expect(
        await code(() => changeField(db(), actor, { fieldId, name: uniqueName(), help: "", expectedVersion: 1 })),
      ).toBe("forbidden");
      expect(await code(() => setFieldRetired(db(), actor, { fieldId, retired: true, expectedVersion: 1 }))).toBe(
        "forbidden",
      );
    }
    expect(await code(() => listFields(db(), null))).not.toBe("ok");
  });

  it("checks names, help text and options, and keeps names unique without regard to case", async () => {
    const name = uniqueName("Customer");
    await field("short-text", undefined, name);
    const create = (input: { name: string; type: FieldType; help?: string; options?: string[] }) =>
      code(() => createField(db(), orgAdmin.actor, { help: "", ...input }));
    expect(await create({ name: name.toUpperCase(), type: "number" })).toBe("conflict");
    expect(await create({ name: "  ", type: "number" })).toBe("validation_failed");
    expect(await create({ name: "x".repeat(41), type: "number" })).toBe("validation_failed");
    expect(await create({ name: uniqueName(), type: "number", help: "x".repeat(201) })).toBe("validation_failed");
    expect(await create({ name: uniqueName(), type: "number", options: ["A"] })).toBe("validation_failed");
    expect(await create({ name: uniqueName(), type: "single-choice", options: ["A", "a"] })).toBe(
      "validation_failed",
    );
    expect(await create({ name: uniqueName(), type: "nonsense" as FieldType })).toBe("validation_failed");
  });

  it("renames with a version check, never changes the type, and audits IDs only", async () => {
    const name = uniqueName("Secret name");
    const fieldId = await field("number", undefined, name);
    const renamed = uniqueName("Other secret");
    await changeField(db(), orgAdmin.actor, { fieldId, name: renamed, help: "Help me", expectedVersion: 1 });
    expect(
      await code(() =>
        changeField(db(), orgAdmin.actor, { fieldId, name: uniqueName(), help: "", expectedVersion: 1 }),
      ),
    ).toBe("conflict");
    const listed = (await listFields(db(), orgAdmin.actor)).find((candidate) => candidate.id === fieldId)!;
    expect(listed).toMatchObject({ name: renamed, type: "number", help: "Help me", retired: false, projects: 0 });
    const audit = await auditDetails(fieldId);
    expect(audit.map((row) => row.event)).toEqual(["fields.created", "fields.changed"]);
    expect(audit[0].details).toEqual({ type: "number" });
    const text = JSON.stringify(audit);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("Help me");
  });

  it("saves options in order: rename, swap, retire, restore and add, never delete", async () => {
    const fieldId = await field("single-choice", ["Low", "High"]);
    const [low, high] = await optionIds(fieldId);
    // A swap of two names, and a new one.
    await saveFieldOptions(db(), orgAdmin.actor, {
      fieldId,
      expectedVersion: await versionOf(fieldId),
      options: [
        { id: high.id, name: "Low", retired: false },
        { id: low.id, name: "High", retired: true },
        { id: null, name: "Middle", retired: false },
      ],
    });
    const after = await optionIds(fieldId);
    expect(after.map((option) => [option.id === high.id, option.name, option.retired])).toEqual([
      [true, "Low", false],
      [false, "High", true],
      [false, "Middle", false],
    ]);
    // Leaving one out, listing one twice or naming another field's option is refused.
    const version = await versionOf(fieldId);
    const otherField = await field("single-choice", ["Elsewhere"]);
    const [elsewhere] = await optionIds(otherField);
    for (const options of [
      after.slice(1).map(({ id, name, retired }) => ({ id, name, retired })),
      [...after, after[0]].map(({ id, name, retired }, i) => ({ id, name: `${name}${i}`, retired })),
      [...after.map(({ id, name, retired }) => ({ id, name, retired })), { id: elsewhere.id, name: "X", retired: false }],
    ]) {
      expect(await code(() => saveFieldOptions(db(), orgAdmin.actor, { fieldId, expectedVersion: version, options }))).toBe(
        "validation_failed",
      );
    }
    expect(
      await code(() =>
        saveFieldOptions(db(), orgAdmin.actor, {
          fieldId,
          expectedVersion: version - 1,
          options: after.map(({ id, name, retired }) => ({ id, name, retired })),
        }),
      ),
    ).toBe("conflict");
    const numberField = await field("number");
    expect(
      await code(() =>
        saveFieldOptions(db(), orgAdmin.actor, { fieldId: numberField, expectedVersion: 1, options: [] }),
      ),
    ).toBe("validation_failed");
    const audit = await auditDetails(fieldId);
    expect(audit.at(-1)).toMatchObject({ event: "fields.options-changed" });
    expect(JSON.stringify(audit)).not.toContain("Middle");
  });

  it("caps an organization at 200 fields, retired ones counted (D5)", async () => {
    const organizationId = await getTestOrganizationId();
    const [{ total }] = await db()
      .select({ total: count() })
      .from(customFields)
      .where(eq(customFields.organizationId, organizationId));
    const fillers = await db()
      .insert(customFields)
      .values(
        Array.from({ length: MAX_FIELDS - total }, () => ({
          organizationId,
          name: uniqueName("Filler"),
          type: "short-text" as const,
          help: "",
        })),
      )
      .returning({ id: customFields.id });
    try {
      expect(await code(() => createField(db(), orgAdmin.actor, { name: uniqueName(), type: "date", help: "" }))).toBe(
        "validation_failed",
      );
    } finally {
      await db()
        .delete(customFields)
        .where(
          inArray(
            customFields.id,
            fillers.map((row) => row.id),
          ),
        );
    }
    expect(await code(() => createField(db(), orgAdmin.actor, { name: uniqueName(), type: "date", help: "" }))).toBe(
      "ok",
    );
  });
});

describe("project setup (7.2, 7.3, D12, D13)", () => {
  it("is for project administrators; organization admins get no automatic access", async () => {
    const { id } = await project();
    for (const actor of [member.actor, viewer.actor]) {
      expect(await code(() => getProjectFieldSetup(db(), actor, id))).toBe("forbidden");
    }
    for (const actor of [orgAdmin.actor, stranger.actor]) {
      expect(await code(() => getProjectFieldSetup(db(), actor, id))).toBe("not_found");
      expect(await code(() => getBoardCardFields(db(), actor, id))).toBe("not_found");
    }
    expect(
      await code(() =>
        setProjectTypeFields(db(), member.actor, { projectId: id, itemTypeId: taskType, shown: [], fields: [] }),
      ),
    ).toBe("forbidden");
  });

  it("orders fields per type, marks required ones, refuses stale or invalid setups, and audits IDs", async () => {
    const { id } = await project();
    const text = await field("short-text");
    const box = await field("checkbox");
    const date = await field("date");
    await useFields(id, taskType, [
      { fieldId: date, required: false },
      { fieldId: text, required: true },
    ]);
    expect(await setupOf(id, taskType)).toEqual([
      { fieldId: date, required: false },
      { fieldId: text, required: true },
    ]);
    expect(await setupOf(id, bugType)).toEqual([]);
    const set = (fields: TypeFieldSetup, shown?: TypeFieldSetup, itemTypeId = taskType) =>
      code(async () =>
        setProjectTypeFields(db(), projectAdmin.actor, {
          projectId: id,
          itemTypeId,
          shown: shown ?? (await setupOf(id, itemTypeId)),
          fields,
        }),
      );
    expect(await set([{ fieldId: box, required: false }], [])).toBe("conflict");
    expect(await set([{ fieldId: box, required: true }])).toBe("validation_failed");
    expect(await set([{ fieldId: text, required: false }, { fieldId: text, required: false }])).toBe(
      "validation_failed",
    );
    expect(await set([{ fieldId: randomUUID(), required: false }])).toBe("validation_failed");
    // A type the project doesn't use.
    const otherType = await builtInTypeId("story");
    const basic = await createProjectRow(sbuId, projectAdmin.user, "basic");
    await grantRole(basic.id, { type: "user", id: projectAdmin.user.id }, "administrator");
    expect(
      await code(() =>
        setProjectTypeFields(db(), projectAdmin.actor, { projectId: basic.id, itemTypeId: otherType, shown: [], fields: [] }),
      ),
    ).toBe("validation_failed");
    // Copying another type's setup is saving the same list for it.
    expect(await set(await setupOf(id, taskType), [], bugType)).toBe("ok");
    expect(await setupOf(id, bugType)).toEqual(await setupOf(id, taskType));

    const audit = (await auditDetails(id)).filter((row) => row.event === "projects.fields-changed");
    expect(audit[0].details).toEqual({ itemTypeId: taskType, added: [date, text], removed: [], required: [text], reordered: false });
    const listed = (await listFields(db(), orgAdmin.actor)).find((candidate) => candidate.id === text)!;
    expect(listed.projects).toBe(1);
  });

  it("allows 50 fields on a type, not 51 (D5)", async () => {
    const { id } = await project();
    const organizationId = await getTestOrganizationId();
    const made = await db()
      .insert(customFields)
      .values(
        Array.from({ length: MAX_FIELDS_PER_TYPE + 1 }, () => ({
          organizationId,
          name: uniqueName("Many"),
          type: "number" as const,
          help: "",
        })),
      )
      .returning({ id: customFields.id });
    const ids = made.map((row) => row.id);
    try {
      const setup = ids.map((fieldId) => ({ fieldId, required: false }));
      expect(
        await code(() =>
          setProjectTypeFields(db(), projectAdmin.actor, { projectId: id, itemTypeId: taskType, shown: [], fields: setup }),
        ),
      ).toBe("validation_failed");
      expect(
        await code(() =>
          setProjectTypeFields(db(), projectAdmin.actor, {
            projectId: id,
            itemTypeId: taskType,
            shown: [],
            fields: setup.slice(0, MAX_FIELDS_PER_TYPE),
          }),
        ),
      ).toBe("ok");
    } finally {
      await db().delete(projectItemTypeFields).where(inArray(projectItemTypeFields.fieldId, ids));
      await db().delete(customFields).where(inArray(customFields.id, ids));
    }
  });
});

describe("values (7.2, D6 to D10)", () => {
  let projectId: string;
  let projectKey: string;
  const fields = {} as Record<FieldType, string>;
  let options: { id: string; name: string }[];
  let many: { id: string; name: string }[];

  beforeAll(async () => {
    ({ id: projectId, key: projectKey } = await project());
    for (const type of [
      "short-text",
      "long-text",
      "number",
      "date",
      "date-time",
      "single-choice",
      "multiple-choice",
      "person",
      "people",
      "checkbox",
      "url",
    ] as FieldType[]) {
      fields[type] = await field(type, type.endsWith("choice") ? ["Red", "Green", "Blue"] : undefined);
    }
    await useFields(
      projectId,
      taskType,
      Object.values(fields).map((fieldId) => ({ fieldId, required: false })),
    );
    options = await optionIds(fields["single-choice"]);
    many = await optionIds(fields["multiple-choice"]);
  });

  it("saves, reads back and clears every type, keeping history with IDs", async () => {
    const { itemId } = await createTestItem(member.actor, projectId);
    const values: Record<FieldType, unknown> = {
      "short-text": "Acme",
      "long-text": paragraphDoc("Long words"),
      number: "12.50",
      date: "2026-12-31",
      "date-time": "2026-12-03T10:00:00+02:00",
      "single-choice": options[1].id,
      "multiple-choice": [many[2].id, many[0].id],
      person: other.user.id,
      people: [other.user.id, member.user.id],
      checkbox: true,
      url: "https://example.com/a",
    };
    for (const [type, value] of Object.entries(values)) {
      expect(await save(member.actor, itemId, fields[type as FieldType], value)).toEqual({ outcome: "saved" });
    }
    const shown = await shownFields(viewer.actor, itemId);
    expect(shown[fields.number]).toBe("12.5");
    expect(shown[fields["date-time"]]).toBe("2026-12-03T08:00:00.000Z");
    expect(shown[fields["multiple-choice"]]).toEqual([many[0].id, many[2].id].sort());
    expect(shown[fields.checkbox]).toBe(true);
    expect(shown[fields["long-text"]]).toEqual(paragraphDoc("Long words"));
    const item = await getItem(db(), viewer.actor, { id: itemId });
    expect(item.customFields.people[other.user.id]).toEqual({ name: "Otto Other", active: true });

    const history = await listItemHistory(db(), viewer.actor, itemId);
    const custom = history.filter((row) => row.field === "custom-field");
    expect(custom).toHaveLength(11);
    const byName = (type: FieldType) => custom.find((row) => row.customField?.type === type)!;
    expect(byName("single-choice").to).toEqual(["Green"]);
    expect(byName("people").to).toEqual(expect.arrayContaining(["Otto Other", "Mira Member"]));
    expect(byName("checkbox")).toMatchObject({ from: "No", to: "Yes" });
    // Stored as IDs only: no option or person names in the history rows.
    const stored = await db()
      .select({ to: workItemHistory.toValue })
      .from(workItemHistory)
      .where(and(eq(workItemHistory.itemId, itemId), eq(workItemHistory.field, "custom-field")));
    expect(JSON.stringify(stored)).not.toMatch(/Green|Otto/);

    for (const type of Object.keys(values) as FieldType[]) {
      const empty = type === "checkbox" ? false : null;
      expect(await save(member.actor, itemId, fields[type], empty)).toEqual({ outcome: "saved" });
    }
    expect(Object.values(await shownFields(member.actor, itemId)).every((value) => value === null)).toBe(true);
    const [{ rows }] = await db()
      .select({ rows: count() })
      .from(workItemFieldValues)
      .where(eq(workItemFieldValues.itemId, itemId));
    expect(rows).toBe(0);
  });

  it("refuses invalid values, and returns the current value when another change came first (2.9)", async () => {
    const { itemId } = await createTestItem(member.actor, projectId);
    for (const [type, value] of [
      ["number", "abc"],
      ["date", "2026-02-30"],
      ["date-time", "2026-12-03T10:00"],
      ["url", "javascript:alert(1)"],
      ["single-choice", randomUUID()],
      ["short-text", "x".repeat(256)],
      ["long-text", "<script>alert(1)</script>"],
    ] as [FieldType, unknown][]) {
      expect(await code(() => save(member.actor, itemId, fields[type], value))).toBe("validation_failed");
    }
    // Another field's option.
    const elsewhere = await field("single-choice", ["Elsewhere"]);
    const [foreign] = await optionIds(elsewhere);
    expect(await code(() => save(member.actor, itemId, fields["single-choice"], foreign.id))).toBe(
      "validation_failed",
    );
    // A field not on this type.
    expect(
      await code(() => setItemFieldValue(db(), member.actor, { itemId, fieldId: elsewhere, shown: null, value: null })),
    ).toBe("validation_failed");

    await save(member.actor, itemId, fields["short-text"], "First");
    const stale = await setItemFieldValue(db(), other.actor, {
      itemId,
      fieldId: fields["short-text"],
      shown: null,
      value: "Second",
    });
    expect(stale).toEqual({ outcome: "conflict", current: "First" });
    expect((await shownFields(member.actor, itemId))[fields["short-text"]]).toBe("First");
  });

  it("needs items.edit; hidden and missing items answer alike", async () => {
    const { itemId } = await createTestItem(member.actor, projectId);
    const fieldId = fields["short-text"];
    expect(await code(() => setItemFieldValue(db(), viewer.actor, { itemId, fieldId, shown: null, value: "x" }))).toBe(
      "forbidden",
    );
    const hidden = await code(() =>
      setItemFieldValue(db(), stranger.actor, { itemId, fieldId, shown: null, value: "x" }),
    );
    const missing = await code(() =>
      setItemFieldValue(db(), member.actor, { itemId: randomUUID(), fieldId, shown: null, value: "x" }),
    );
    expect(hidden).toBe(missing);
  });

  it("keeps a retired option an item already has, but offers and accepts it nowhere else (D3)", async () => {
    const fieldId = fields["single-choice"];
    const { itemId } = await createTestItem(member.actor, projectId);
    await save(member.actor, itemId, fieldId, options[0].id);
    const current = await optionIds(fieldId);
    await saveFieldOptions(db(), orgAdmin.actor, {
      fieldId,
      expectedVersion: await versionOf(fieldId),
      options: current.map(({ id, name }) => ({ id, name, retired: id === options[0].id })),
    });
    const view = (await getItem(db(), member.actor, { id: itemId })).customFields.fields.find((f) => f.id === fieldId)!;
    expect(view.value).toBe(options[0].id);
    expect(view.options.find((option) => option.id === options[0].id)).toMatchObject({ retired: true });
    const { itemId: fresh } = await createTestItem(member.actor, projectId);
    const freshView = (await getItem(db(), member.actor, { id: fresh })).customFields.fields.find((f) => f.id === fieldId)!;
    expect(freshView.options.map((option) => option.id)).not.toContain(options[0].id);
    expect(await code(() => save(member.actor, fresh, fieldId, options[0].id))).toBe("validation_failed");
    const forms = await getCreateItemOptions(db(), member.actor, { projectKey });
    const formField = forms.fields[taskType].find((f) => f.id === fieldId)!;
    expect(formField.options.map((option) => option.id)).not.toContain(options[0].id);
    // Restored for the next tests.
    await saveFieldOptions(db(), orgAdmin.actor, {
      fieldId,
      expectedVersion: await versionOf(fieldId),
      options: current.map(({ id, name }) => ({ id, name, retired: false })),
    });
  });

  it("names only active people who can view the item (D8)", async () => {
    const restricted = await createTestItem(member.actor, projectId, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    const person = fields.person;
    expect(await code(() => save(member.actor, restricted.itemId, person, other.user.id))).toBe("validation_failed");
    expect(await code(() => save(member.actor, restricted.itemId, person, stranger.user.id))).toBe(
      "validation_failed",
    );
    expect(await save(member.actor, restricted.itemId, person, member.user.id)).toEqual({ outcome: "saved" });
    const gone = await person_({ status: "deactivated" });
    const plain = await createTestItem(member.actor, projectId);
    expect(await code(() => save(member.actor, plain.itemId, person, gone.id))).toBe("validation_failed");

    // The picker offers the same people.
    const found = (query: string, itemId?: string) =>
      findFieldPeople(db(), member.actor, { projectId, itemId, query }).then((rows) => rows.map((row) => row.name));
    expect(await found("Otto")).toEqual(["Otto Other"]);
    expect(await found("Otto", restricted.itemId)).toEqual([]);
    expect(await found("Stan")).toEqual([]);
    expect(await found("O")).toEqual([]);
    expect(await code(() => findFieldPeople(db(), viewer.actor, { projectId, query: "Otto" }))).toBe("forbidden");
    const hidden = await code(() =>
      findFieldPeople(db(), other.actor, { projectId, itemId: restricted.itemId, query: "Mira" }),
    );
    const missing = await code(() =>
      findFieldPeople(db(), other.actor, { projectId, itemId: randomUUID(), query: "Mira" }),
    );
    expect(hidden).toBe(missing);
  });

  async function person_(options: { status: "deactivated" }) {
    const user = await createUser({ ...options, name: "Gone Person" });
    return user;
  }
});

describe("required fields (7.3, D14)", () => {
  it("must be filled when an item is created, and can't be cleared afterwards", async () => {
    const { id: projectId, key: projectKey } = await project();
    const required = await field("short-text");
    const optional = await field("number");
    const box = await field("checkbox");
    await useFields(projectId, taskType, [
      { fieldId: required, required: true },
      { fieldId: optional, required: false },
      { fieldId: box, required: false },
    ]);
    const forms = await getCreateItemOptions(db(), member.actor, { projectKey });
    expect(forms.fields[taskType].map((f) => [f.id, f.required])).toEqual([
      [required, true],
      [optional, false],
      [box, false],
    ]);
    expect(await code(() => createTestItem(member.actor, projectId))).toBe("validation_failed");
    expect(await code(() => createTestItem(member.actor, projectId, { fields: { [required]: "  " } }))).toBe(
      "validation_failed",
    );
    expect(
      await code(() => createTestItem(member.actor, projectId, { fields: { [required]: "x", [randomUUID()]: "y" } })),
    ).toBe("validation_failed");
    expect(
      await code(() => createTestItem(member.actor, projectId, { fields: { [required]: "x", [optional]: "nope" } })),
    ).toBe("validation_failed");
    const { itemId } = await createTestItem(member.actor, projectId, {
      fields: { [required]: "Filled", [optional]: "3", [box]: true },
    });
    expect(await shownFields(member.actor, itemId)).toEqual({ [required]: "Filled", [optional]: "3", [box]: true });
    // Values set at creation leave no history rows of their own.
    const history = await listItemHistory(db(), member.actor, itemId);
    expect(history.filter((row) => row.field === "custom-field")).toEqual([]);
    expect(await code(() => save(member.actor, itemId, required, null))).toBe("validation_failed");
    expect(await save(member.actor, itemId, optional, null)).toEqual({ outcome: "saved" });
    // Other types don't need it.
    expect(await code(() => createTestItem(member.actor, projectId, { itemTypeId: bugType }))).toBe("ok");
  });

  it("leaves older items and type changes editable, hiding values of fields the new type lacks", async () => {
    const { id: projectId } = await project();
    const text = await field("short-text");
    const later = await field("number");
    await useFields(projectId, taskType, [
      { fieldId: text, required: false },
      { fieldId: later, required: false },
    ]);
    const { itemId } = await createTestItem(member.actor, projectId, { fields: { [text]: "Task only" } });
    // Required only after the item was made: the item still edits, and the value bumps its version.
    await useFields(projectId, taskType, [
      { fieldId: text, required: false },
      { fieldId: later, required: true },
    ]);
    const before = (await getItem(db(), member.actor, { id: itemId })).version;
    expect(await save(member.actor, itemId, text, "Still editable")).toEqual({ outcome: "saved" });
    expect((await getItem(db(), member.actor, { id: itemId })).version).toBe(before + 1);
    await useFields(projectId, bugType, [{ fieldId: later, required: true }]);
    // Changing to a type that requires an empty field is allowed; the text field hides.
    await updateItemField(db(), member.actor, { itemId, field: "type", shown: taskType, value: bugType });
    expect(await shownFields(member.actor, itemId)).toEqual({ [later]: null });
    await updateItemField(db(), member.actor, { itemId, field: "type", shown: bugType, value: taskType });
    expect((await shownFields(member.actor, itemId))[text]).toBe("Still editable");
  });

  it("stops asking once the field is retired", async () => {
    const { id: projectId } = await project();
    const required = await field("date");
    await useFields(projectId, taskType, [{ fieldId: required, required: true }]);
    await setFieldRetired(db(), orgAdmin.actor, { fieldId: required, retired: true, expectedVersion: 1 });
    expect(await code(() => createTestItem(member.actor, projectId))).toBe("ok");
  });
});

describe("hiding and showing values (7.5, D4, D11)", () => {
  it("hides values when a field leaves a type or retires, and shows them again on return", async () => {
    const { id: projectId } = await project();
    const fieldId = await field("short-text");
    const kept = await field("number");
    await useFields(projectId, taskType, [
      { fieldId, required: false },
      { fieldId: kept, required: false },
    ]);
    const { itemId } = await createTestItem(member.actor, projectId, { fields: { [fieldId]: "Kept value" } });

    await useFields(projectId, taskType, [{ fieldId: kept, required: false }]);
    expect(await shownFields(member.actor, itemId)).toEqual({ [kept]: null });
    expect(
      await code(() => setItemFieldValue(db(), member.actor, { itemId, fieldId, shown: "Kept value", value: "x" })),
    ).toBe("validation_failed");
    await useFields(projectId, taskType, [
      { fieldId: kept, required: false },
      { fieldId, required: false },
    ]);
    expect((await shownFields(member.actor, itemId))[fieldId]).toBe("Kept value");

    // Retiring keeps the field's place; restoring puts it back there.
    await useFields(projectId, taskType, [
      { fieldId, required: false },
      { fieldId: kept, required: false },
    ]);
    await setFieldRetired(db(), orgAdmin.actor, { fieldId, retired: true, expectedVersion: await versionOf(fieldId) });
    expect(await shownFields(member.actor, itemId)).toEqual({ [kept]: null });
    expect(await setupOf(projectId, taskType)).toEqual([{ fieldId: kept, required: false }]);
    // Saving the setup while retired leaves the retired field's row alone.
    await useFields(projectId, taskType, [{ fieldId: kept, required: true }]);
    const staleVersion = (await versionOf(fieldId)) - 1;
    expect(
      await code(() => setFieldRetired(db(), orgAdmin.actor, { fieldId, retired: true, expectedVersion: staleVersion })),
    ).toBe("conflict");
    await setFieldRetired(db(), orgAdmin.actor, { fieldId, retired: false, expectedVersion: await versionOf(fieldId) });
    expect(await setupOf(projectId, taskType)).toEqual([
      { fieldId, required: false },
      { fieldId: kept, required: true },
    ]);
    expect((await shownFields(member.actor, itemId))[fieldId]).toBe("Kept value");
    expect((await auditDetails(fieldId)).map((row) => row.event)).toEqual([
      "fields.created",
      "fields.retired",
      "fields.restored",
    ]);
  });
});

describe("board card fields (7.4, C1, D16)", () => {
  it("shows up to three chosen fields on cards of types that use them, with values", async () => {
    const project_ = await project("kanban");
    const projectId = project_.id;
    const text = await field("short-text");
    const choice = await field("multiple-choice", ["Alpha", "Beta"]);
    const who = await field("person");
    const unused = await field("number");
    const fourth = await field("date");
    await useFields(projectId, taskType, [
      { fieldId: text, required: false },
      { fieldId: choice, required: false },
      { fieldId: who, required: false },
      { fieldId: fourth, required: false },
    ]);
    await useFields(projectId, bugType, [{ fieldId: text, required: false }]);
    const [alpha, beta] = await optionIds(choice);

    const settings = await getBoardCardFields(db(), projectAdmin.actor, projectId);
    expect(settings.chosen).toEqual([]);
    expect(new Set(settings.choices.map((choice_) => choice_.id))).toEqual(new Set([text, choice, who, fourth]));
    const choose = (fieldIds: string[], shown: string[]) =>
      code(() => setBoardCardFields(db(), projectAdmin.actor, { projectId, shown, fieldIds }));
    expect(await choose([text, choice, who, fourth], [])).toBe("validation_failed");
    expect(await choose([unused], [])).toBe("validation_failed");
    expect(await choose([text, text], [])).toBe("validation_failed");
    expect(await choose([who, choice, text], [])).toBe("ok");
    expect(await choose([text], [])).toBe("conflict");
    expect(await code(() => setBoardCardFields(db(), member.actor, { projectId, shown: [who, choice, text], fieldIds: [] }))).toBe(
      "forbidden",
    );

    const task = await createTestItem(member.actor, projectId, {
      fields: { [text]: "Card text", [choice]: [beta.id, alpha.id], [who]: other.user.id },
    });
    const bug = await createTestItem(member.actor, projectId, { itemTypeId: bugType, fields: { [text]: "Bug text" } });
    const empty = await createTestItem(member.actor, projectId);
    const board = await getBoard(db(), viewer.actor, { projectKey: project_.key, filters: [], cards: 100 });
    const card = (id: string) => board.cards.find((candidate) => candidate.id === id)!;
    expect(card(task.itemId).fields.map((f) => [f.name.length > 0, f.type, f.text])).toEqual([
      [true, "person", "Otto Other"],
      [true, "multiple-choice", "Alpha, Beta"],
      [true, "short-text", "Card text"],
    ]);
    expect(card(task.itemId).fields[0].people).toEqual(["Otto Other"]);
    expect(card(bug.itemId).fields.map((f) => f.text)).toEqual(["Bug text"]);
    expect(card(empty.itemId).fields).toEqual([]);

    // A retired card field drops off and comes back in its place.
    await setFieldRetired(db(), orgAdmin.actor, { fieldId: who, retired: true, expectedVersion: 1 });
    expect((await getBoardCardFields(db(), projectAdmin.actor, projectId)).chosen).toEqual([choice, text]);
    await setFieldRetired(db(), orgAdmin.actor, { fieldId: who, retired: false, expectedVersion: 2 });
    expect((await getBoardCardFields(db(), projectAdmin.actor, projectId)).chosen).toEqual([who, choice, text]);
    const rows = await db().select().from(boardCardFields);
    expect(rows.filter((row) => row.fieldId === who)).toHaveLength(1);

    const audit = (await auditDetails(projectId)).filter((row) => row.event === "boards.card-fields-changed");
    expect(audit.map((row) => row.details)).toEqual([{ fieldIds: [who, choice, text] }]);
  });
});

describe("what the options list holds", () => {
  it("never deletes options", async () => {
    const fieldId = await field("multiple-choice", ["One"]);
    const before = await db().select().from(customFieldOptions).where(eq(customFieldOptions.fieldId, fieldId));
    await saveFieldOptions(db(), orgAdmin.actor, {
      fieldId,
      expectedVersion: await versionOf(fieldId),
      options: [{ id: before[0].id, name: "One", retired: true }],
    });
    const after = await db().select().from(customFieldOptions).where(eq(customFieldOptions.fieldId, fieldId));
    expect(after).toHaveLength(1);
    expect(after[0].retiredAt).not.toBeNull();
  });
});
