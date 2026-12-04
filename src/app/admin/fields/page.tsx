import type { Metadata } from "next";

import { changeFieldAction, createFieldAction, setFieldRetiredAction } from "@/app/items/field-actions";
import { ActionForm } from "@/components/action-form";
import { Badge, Empty, Field, List, Notice, Section, Select, TextArea } from "@/components/fields";
import { FieldOptionsEditor } from "@/components/field-options-editor";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadFieldsPage } from "@/http/page-data";
import {
  FIELD_TYPE_LABELS,
  FIELD_TYPES,
  hasOptions,
  MAX_FIELD_HELP,
  MAX_FIELD_NAME,
  MAX_FIELDS,
} from "@/modules/fields/field-rules";

export const metadata: Metadata = { title: "Custom fields" };

/** The organization's custom fields, for organization admins (7.1, 7.2, Phase 10 C2, D1 to D4, D18). */
export default async function FieldsPage() {
  const { actor } = await requirePageAccount();
  const fields = await loadFieldsPage(actor);

  return (
    <Page title="Custom fields" sidebar="admin">
      <Notice kind="info">
        Project administrators choose which of these fields each item type uses. A field&apos;s type
        can&apos;t change. Retiring a field hides it everywhere and keeps its values, so restoring it
        brings them back.
      </Notice>
      {fields.length === 0 ? (
        <Empty>No custom fields yet.</Empty>
      ) : (
        <List label="Custom fields">
          {fields.map((field) => (
            <li key={field.id} aria-label={`Custom field: ${field.name}`} className="px-4 py-2">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {field.name}
                <Badge kind="info">{FIELD_TYPE_LABELS[field.type]}</Badge>
                {field.retired && <Badge kind="warning">Retired</Badge>}
                <span className="text-sm font-normal text-muted">
                  {field.projects === 0
                    ? "No projects use it"
                    : field.projects === 1
                      ? "1 project uses it"
                      : `${field.projects} projects use it`}
                </span>
              </p>
              <ActionForm action={changeFieldAction} submit="Save field">
                <input type="hidden" name="fieldId" value={field.id} />
                <input type="hidden" name="version" value={field.version} />
                <Field
                  key={`${field.id}-name-${field.version}`}
                  label={`Name of ${field.name}`}
                  name="name"
                  defaultValue={field.name}
                  maxLength={MAX_FIELD_NAME}
                />
                <Field
                  key={`${field.id}-help-${field.version}`}
                  label={`Help text of ${field.name}`}
                  name="help"
                  defaultValue={field.help}
                  maxLength={MAX_FIELD_HELP}
                  required={false}
                />
              </ActionForm>
              {hasOptions(field.type) && (
                <FieldOptionsEditor
                  key={`${field.id}-options-${field.version}`}
                  fieldId={field.id}
                  fieldName={field.name}
                  version={field.version}
                  options={field.options}
                />
              )}
              <ActionForm
                action={setFieldRetiredAction}
                submit={field.retired ? `Restore ${field.name}` : `Retire ${field.name}`}
                kind="secondary"
              >
                <input type="hidden" name="fieldId" value={field.id} />
                <input type="hidden" name="version" value={field.version} />
                <input type="hidden" name="retired" value={field.retired ? "false" : "true"} />
              </ActionForm>
            </li>
          ))}
        </List>
      )}
      <Section title="Add a field">
        {fields.length >= MAX_FIELDS ? (
          <Notice kind="warning">An organization can have up to {MAX_FIELDS} fields, retired ones counted.</Notice>
        ) : (
          <ActionForm action={createFieldAction} submit="Add field">
            <Field label="Name" name="name" maxLength={MAX_FIELD_NAME} />
            <Select label="Type" name="type" defaultValue="short-text">
              {FIELD_TYPES.map((type) => (
                <option key={type} value={type}>
                  {FIELD_TYPE_LABELS[type]}
                </option>
              ))}
            </Select>
            <Field label="Help text (optional)" name="help" maxLength={MAX_FIELD_HELP} required={false} />
            <TextArea
              label="Options (for single and multiple choice)"
              name="options"
              hint="One option per line. More can be added later."
            />
          </ActionForm>
        )}
      </Section>
    </Page>
  );
}
