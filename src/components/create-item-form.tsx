"use client";

import type { JSONContent } from "@tiptap/core";
import { X } from "lucide-react";
import { useState } from "react";

import { createItemAction } from "@/app/items/actions";
import { DEFAULT_PRIORITY, MAX_SUMMARY } from "@/modules/work-items/item-rules";

import { ActionForm } from "./action-form";
import { CreateFormFields, type CustomField } from "./custom-fields";
import { isEmptyDoc, RichTextEditor } from "./editor/rich-text-editor";
import { Checkbox, Field, Select } from "./fields";
import { PendingAttachments } from "./files/pending-attachments";
import { PersonPicker, type PickedPerson } from "./person-picker";

type Option = { id: string; name: string };
type TypeOption = Option & { level?: string };
type EpicOption = { id: string; key: string; summary: string; done: boolean };

/** Check boxes for components or versions (Phase 15 D19), left out when there are none. */
function Choices({
  legend,
  name,
  choices,
}: {
  legend: string;
  name: string;
  choices: (Option & { state?: string })[];
}) {
  if (choices.length === 0) return null;
  return (
    <fieldset className="w-full">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
        {choices.map((choice) => (
          <label key={choice.id} className="flex min-h-8 items-center gap-2 text-sm">
            <input type="checkbox" name={name} value={choice.id} />
            {choice.name}
            {choice.state === "released" ? " (released)" : ""}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Create an item, a subtask, or an epic's child (2.1 to 2.5, D8, D16, D23; Phase 9 D6). A new
 * story, task or bug can join an epic; an epic can't.
 */
export function CreateItemForm({
  projectId,
  parentId,
  parentLevel = null,
  requestKey,
  types,
  priorities,
  mayAssign,
  mayRestrict,
  estimateUnit,
  epics = [],
  fields = {},
  summary = "",
  mayAttach = false,
  maxUploadMegabytes = 100,
  components = [],
  versions = [],
}: {
  projectId: string;
  parentId: string | null;
  parentLevel?: "epic" | "standard" | null;
  /** New for each form shown, so a retried submit makes one item (D16). */
  requestKey: string;
  types: TypeOption[];
  priorities: Option[];
  mayAssign: boolean;
  mayRestrict: boolean;
  estimateUnit: "points" | "hours";
  epics?: EpicOption[];
  /** Custom fields by type ID (Phase 10 D17). */
  fields?: Record<string, Omit<CustomField, "value">[]>;
  /** Carried over from the backlog's inline create (Phase 10 D15). */
  summary?: string;
  /** Files and pasted images, uploaded before the item exists (Phase 11 D18). */
  mayAttach?: boolean;
  maxUploadMegabytes?: number;
  /** The project's components and versions to choose from (Phase 15 D19); none for a subtask's versions. */
  components?: Option[];
  versions?: (Option & { state: string })[];
}) {
  const uploads = mayAttach ? { place: { projectId }, maxMegabytes: maxUploadMegabytes } : undefined;
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const choosesEpic = !parentId && epics.length > 0 && types.find((type) => type.id === typeId)?.level !== "epic";
  const [description, setDescription] = useState<JSONContent | null>(null);
  const [assignee, setAssignee] = useState<PickedPerson | null>(null);
  const [restrict, setRestrict] = useState(false);
  const [others, setOthers] = useState<PickedPerson[]>([]);
  const medium = priorities.find((priority) => priority.name === DEFAULT_PRIORITY) ?? priorities[0];

  return (
    <ActionForm action={createItemAction} submit={parentLevel === "standard" ? "Create subtask" : "Create item"}>
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="requestKey" value={requestKey} />
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      <Select label="Type" name="itemTypeId" value={typeId} onChange={(event) => setTypeId(event.target.value)}>
        {types.map((type) => (
          <option key={type.id} value={type.id}>
            {type.name}
          </option>
        ))}
      </Select>
      <Field label="Summary" name="summary" maxLength={MAX_SUMMARY} defaultValue={summary} />
      <div className="w-full">
        <p id="new-description" className="mb-1 text-sm font-medium">
          Description
        </p>
        <RichTextEditor
          initial={null}
          names={{}}
          projectId={projectId}
          label="Description"
          onChange={setDescription}
          uploads={uploads}
        />
        <input
          type="hidden"
          name="description"
          value={description && !isEmptyDoc(description) ? JSON.stringify(description) : ""}
        />
      </div>
      {choosesEpic && (
        <Select label="Epic (optional)" name="epicId" defaultValue="">
          <option value="">No epic</option>
          {epics.map((epic) => (
            <option key={epic.id} value={epic.id}>
              {epic.key}: {epic.summary}
              {epic.done ? " (done)" : ""}
            </option>
          ))}
        </Select>
      )}
      <CreateFormFields
        key={typeId}
        projectId={projectId}
        fields={(fields[typeId] ?? []).map((field) => ({ ...field, value: null }))}
        uploads={uploads}
      />
      {mayAttach && <PendingAttachments projectId={projectId} maxMegabytes={maxUploadMegabytes} />}
      <Select label="Priority" name="priorityId" defaultValue={medium?.id}>
        {priorities.map((priority) => (
          <option key={priority.id} value={priority.id}>
            {priority.name}
          </option>
        ))}
      </Select>
      {mayAssign && (
        <div className="w-full">
          {assignee ? (
            <p className="text-sm">
              <span className="font-medium">Assignee:</span> {assignee.name}{" "}
              <button
                type="button"
                className="text-link underline"
                onClick={() => setAssignee(null)}
              >
                Change
              </button>
              <input type="hidden" name="assigneeUserId" value={assignee.id} />
            </p>
          ) : (
            <PersonPicker
              kind="assignee"
              projectId={projectId}
              label="Assignee (optional)"
              onPick={setAssignee}
            />
          )}
        </div>
      )}
      <Field
        label="Labels (optional)"
        name="labels"
        required={false}
        hint="Separate labels with spaces or commas."
      />
      <Choices legend="Components (optional)" name="componentId" choices={components} />
      <Choices legend="Fix versions (optional)" name="fixVersionId" choices={versions} />
      <Choices legend="Affects versions (optional)" name="affectsVersionId" choices={versions} />
      <Field label="Start date (optional)" name="startDate" type="date" required={false} />
      <Field label="Due date (optional)" name="dueDate" type="date" required={false} />
      <Field
        label={`Estimate in ${estimateUnit === "hours" ? "hours" : "story points"} (optional)`}
        name="estimate"
        inputMode="decimal"
        maxLength={7}
        required={false}
      />
      {/* An hours project's estimate is its original estimate (Phase 12 C2, D18). */}
      {estimateUnit === "points" && (
        <Field
          label="Original estimate (optional)"
          name="originalEstimate"
          maxLength={20}
          autoComplete="off"
          required={false}
          hint="Time, like 2h, 45m or 1h 30m."
        />
      )}
      {mayRestrict && (
        <fieldset className="w-full rounded-md border border-line px-4 py-3">
          <legend className="px-1 text-sm font-semibold">Who can see it</legend>
          <Checkbox
            name="restrict"
            checked={restrict}
            onChange={(event) => setRestrict(event.target.checked)}
            label="Only me and the people I choose"
          />
          {restrict && (
            <div className="mt-2">
              <ul aria-label="Also allowed" className="mb-2 flex flex-wrap gap-1.5">
                {others.map((person) => (
                  <li
                    key={person.id}
                    className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pr-1 pl-2.5 text-sm"
                  >
                    {person.name}
                    <input type="hidden" name="restrictUser" value={person.id} />
                    <button
                      type="button"
                      aria-label={`Remove ${person.name}`}
                      title={`Remove ${person.name}`}
                      onClick={() => setOthers((list) => list.filter((p) => p.id !== person.id))}
                      className="inline-flex size-6 items-center justify-center rounded-full hover:bg-hover"
                    >
                      <X aria-hidden size={14} />
                    </button>
                  </li>
                ))}
              </ul>
              <PersonPicker
                kind="project"
                projectId={projectId}
                label="Also allow"
                exclude={others.map((person) => person.id)}
                onPick={(person) => setOthers((list) => [...list, person])}
              />
              <p className="mt-1 text-sm text-muted">
                Groups can be added from the item once it is created.
              </p>
            </div>
          )}
        </fieldset>
      )}
    </ActionForm>
  );
}
