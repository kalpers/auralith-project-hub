import {
  archiveListEntryAction,
  createListEntryAction,
  moveListEntryAction,
  renameListEntryAction,
  setDefaultListEntryAction,
} from "@/app/admin/lists/actions";
import { ActionForm } from "@/components/action-form";
import { Badge, Field, List, Notice, Section } from "@/components/fields";
import { MAX_LIST_NAME } from "@/modules/work-items/list-rules";

export type RankedEntry = {
  id: string;
  name: string;
  isDefault: boolean;
  archived: boolean;
  version: number;
};

/**
 * One of the organization's ranked lists, priorities or resolutions, for people who may manage lists
 * (16.2, Phase 20 D3, D4). Shared by both screens.
 */
export function RankedListAdmin({
  list,
  noun,
  entries,
  note,
  defaultMeaning,
}: {
  list: "priority" | "resolution";
  noun: string;
  entries: RankedEntry[];
  note: string;
  defaultMeaning: string;
}) {
  const hidden = (entry: RankedEntry) => (
    <>
      <input type="hidden" name="list" value={list} />
      <input type="hidden" name="entryId" value={entry.id} />
      <input type="hidden" name="version" value={entry.version} />
    </>
  );
  return (
    <>
      <Notice kind="info">{note}</Notice>
      <List label={`${noun} list`}>
        {entries.map((entry, index) => (
          <li key={entry.id} aria-label={`${noun}: ${entry.name}`} className="px-4">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              {entry.name}
              {entry.isDefault && <Badge kind="info">Default</Badge>}
              {entry.archived && <Badge>Archived</Badge>}
            </p>
            <ActionForm action={renameListEntryAction} submit="Save name">
              {hidden(entry)}
              <Field
                key={`${entry.id}-${entry.version}`}
                label={`Name of ${entry.name}`}
                name="name"
                defaultValue={entry.name}
                maxLength={MAX_LIST_NAME}
              />
            </ActionForm>
            <div className="flex flex-wrap gap-x-4">
              {index > 0 && (
                <ActionForm action={moveListEntryAction} submit={`Move ${entry.name} up`} kind="secondary">
                  {hidden(entry)}
                  <input type="hidden" name="direction" value="up" />
                </ActionForm>
              )}
              {index < entries.length - 1 && (
                <ActionForm action={moveListEntryAction} submit={`Move ${entry.name} down`} kind="secondary">
                  {hidden(entry)}
                  <input type="hidden" name="direction" value="down" />
                </ActionForm>
              )}
              {!entry.isDefault && !entry.archived && (
                <ActionForm
                  action={setDefaultListEntryAction}
                  submit={`Make ${entry.name} the default`}
                  kind="secondary"
                >
                  {hidden(entry)}
                </ActionForm>
              )}
              {!entry.isDefault && (
                <ActionForm
                  action={archiveListEntryAction}
                  submit={entry.archived ? `Restore ${entry.name}` : `Archive ${entry.name}`}
                  kind="secondary"
                >
                  {hidden(entry)}
                  <input type="hidden" name="archived" value={entry.archived ? "no" : "yes"} />
                </ActionForm>
              )}
            </div>
          </li>
        ))}
      </List>
      <Section title={`Add a ${noun.toLowerCase()}`}>
        <ActionForm action={createListEntryAction} submit={`Add ${noun.toLowerCase()}`}>
          <input type="hidden" name="list" value={list} />
          <Field label="Name" name="name" maxLength={MAX_LIST_NAME} />
        </ActionForm>
        <p className="text-sm text-muted">{defaultMeaning}</p>
      </Section>
    </>
  );
}
