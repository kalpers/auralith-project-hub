"use client";

import { useState } from "react";

import {
  changeVersionStateAction,
  createComponentAction,
  createVersionAction,
  deleteComponentAction,
  deleteVersionAction,
  releaseVersionAction,
  updateComponentAction,
  updateVersionAction,
} from "@/app/projects/release-actions";
import { MAX_RELEASE_DESCRIPTION, MAX_RELEASE_NAME } from "@/modules/releases/release-rules";

import { ActionForm } from "./action-form";
import { buttonClass, Field, TextArea } from "./fields";
import { PersonPicker, type PickedPerson } from "./person-picker";

type VersionValues = {
  name: string;
  description: string;
  startDate: string | null;
  releaseDate: string | null;
};

function VersionFields({ values }: { values?: VersionValues }) {
  return (
    <>
      <Field label="Name" name="name" maxLength={MAX_RELEASE_NAME} defaultValue={values?.name} />
      <TextArea
        label="Description (optional)"
        name="description"
        rows={2}
        maxLength={MAX_RELEASE_DESCRIPTION}
        defaultValue={values?.description}
      />
      <div className="flex w-full max-w-md flex-wrap gap-3 sm:flex-nowrap">
        <Field
          label="Start date (optional)"
          name="startDate"
          type="date"
          required={false}
          defaultValue={values?.startDate ?? ""}
        />
        <Field
          label="Release date (optional)"
          name="releaseDate"
          type="date"
          required={false}
          defaultValue={values?.releaseDate ?? ""}
        />
      </div>
    </>
  );
}

/** Adds a version (13.1, Phase 15 D6). */
export function CreateVersionForm({ projectId, projectKey }: { projectId: string; projectKey: string }) {
  return (
    <ActionForm action={createVersionAction} submit="Create version">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="projectKey" value={projectKey} />
      <VersionFields />
    </ActionForm>
  );
}

/** Edits a version's name, description and dates (D8). */
export function EditVersionForm({
  versionId,
  version,
  values,
}: {
  versionId: string;
  version: number;
  values: VersionValues;
}) {
  return (
    <ActionForm action={updateVersionAction} submit="Save version">
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="version" value={version} />
      <VersionFields values={values} />
    </ActionForm>
  );
}

/**
 * Releases a version (13.3, D14): the day, and what happens to its unfinished items. The count is
 * of items the reader can see; the move takes them all (C2).
 */
export function ReleaseVersionForm({
  versionId,
  version,
  releaseDate,
  unfinished,
  targets,
  requestKey,
}: {
  versionId: string;
  version: number;
  releaseDate: string;
  unfinished: number;
  targets: { id: string; name: string }[];
  requestKey: string;
}) {
  return (
    <ActionForm action={releaseVersionAction} submit="Release" kind="primary" hideWhenDone>
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="requestKey" value={requestKey} />
      <Field label="Release date" name="releaseDate" type="date" defaultValue={releaseDate} />
      {unfinished > 0 && (
        <fieldset className="w-full">
          <legend className="mb-1 text-sm font-medium">
            {`${unfinished} unfinished ${unfinished === 1 ? "item" : "items"} you can see`}
          </legend>
          <label className="flex min-h-8 items-center gap-2 text-sm">
            <input type="radio" name="unfinished" value="leave" defaultChecked />
            Leave them in this version
          </label>
          {targets.map((target) => (
            <label key={target.id} className="flex min-h-8 items-center gap-2 text-sm">
              <input type="radio" name="unfinished" value={target.id} />
              Move them to {target.name}
            </label>
          ))}
          <p className="mt-1 text-sm text-muted">
            A move takes every unfinished item with this fix version, including ones you can&apos;t see.
          </p>
        </fieldset>
      )}
    </ActionForm>
  );
}

/** Unreleases, archives or unarchives a version (D9). */
export function VersionStepForm({
  versionId,
  version,
  step,
  label,
}: {
  versionId: string;
  version: number;
  step: "unrelease" | "archive" | "unarchive";
  label: string;
}) {
  return (
    <ActionForm action={changeVersionStateAction} submit={label} kind="secondary">
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="step" value={step} />
    </ActionForm>
  );
}

/** Deletes a version no item uses (D8). */
export function DeleteVersionForm({
  versionId,
  version,
  projectKey,
}: {
  versionId: string;
  version: number;
  projectKey: string;
}) {
  return (
    <ActionForm action={deleteVersionAction} submit="Delete version" kind="danger">
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="projectKey" value={projectKey} />
    </ActionForm>
  );
}

/** Copies the release notes as plain text (D17). */
export function CopyNotesButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={buttonClass("secondary")}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("failed");
          }
        }}
      >
        Copy as text
      </button>
      <span aria-live="polite" className="text-sm text-muted">
        {state === "copied"
          ? "Copied."
          : state === "failed"
            ? "Couldn't copy. Select the notes and copy them instead."
            : ""}
      </span>
    </div>
  );
}

type ComponentValues = {
  name: string;
  description: string;
  defaultAssignee: { id: string; name: string } | null;
};

function ComponentFields({ projectId, values }: { projectId: string; values?: ComponentValues }) {
  const [assignee, setAssignee] = useState<PickedPerson | { id: string; name: string } | null>(
    values?.defaultAssignee ?? null,
  );
  return (
    <>
      <Field label="Name" name="name" maxLength={MAX_RELEASE_NAME} defaultValue={values?.name} />
      <TextArea
        label="Description (optional)"
        name="description"
        rows={2}
        maxLength={MAX_RELEASE_DESCRIPTION}
        defaultValue={values?.description}
      />
      <div className="w-full">
        {assignee ? (
          <p className="text-sm">
            <span className="font-medium">Default assignee:</span> {assignee.name}{" "}
            <button type="button" className="text-link underline" onClick={() => setAssignee(null)}>
              Change
            </button>
            <input type="hidden" name="defaultAssigneeUserId" value={assignee.id} />
          </p>
        ) : (
          <PersonPicker
            kind="assignee"
            projectId={projectId}
            label="Default assignee (optional)"
            onPick={setAssignee}
          />
        )}
      </div>
    </>
  );
}

/** Adds a component (1.5, D1). */
export function CreateComponentForm({ projectId }: { projectId: string }) {
  return (
    <ActionForm action={createComponentAction} submit="Create component">
      <input type="hidden" name="projectId" value={projectId} />
      <ComponentFields projectId={projectId} />
    </ActionForm>
  );
}

/** Edits a component, or deletes it when no item uses it (D1, D3, D5). */
export function EditComponentForm({
  projectId,
  componentId,
  version,
  values,
}: {
  projectId: string;
  componentId: string;
  version: number;
  values: ComponentValues;
}) {
  return (
    <>
      <ActionForm action={updateComponentAction} submit="Save component">
        <input type="hidden" name="componentId" value={componentId} />
        <input type="hidden" name="version" value={version} />
        <ComponentFields projectId={projectId} values={values} />
      </ActionForm>
      <ActionForm action={deleteComponentAction} submit="Delete component" kind="danger">
        <input type="hidden" name="componentId" value={componentId} />
        <input type="hidden" name="version" value={version} />
      </ActionForm>
    </>
  );
}
