import type { Metadata } from "next";

import { changeItemTypeAction, createItemTypeAction } from "@/app/items/actions";
import { ActionForm } from "@/components/action-form";
import { Badge, Field, List, Notice, Section, Select } from "@/components/fields";
import { ICON_LABELS, TypeIcon } from "@/components/item-icons";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadItemTypesPage } from "@/http/page-data";
import { ITEM_ICONS, MAX_TYPE_NAME, type ItemIcon } from "@/modules/work-items/item-rules";

export const metadata: Metadata = { title: "Item types" };

function IconChoice({ selected, label = "Icon" }: { selected: ItemIcon; label?: string }) {
  return (
    <Select label={label} name="icon" defaultValue={selected}>
      {ITEM_ICONS.map((icon) => (
        <option key={icon} value={icon}>
          {ICON_LABELS[icon]}
        </option>
      ))}
    </Select>
  );
}

/** The organization's item types, for organization admins (2.1, D1, C4). */
export default async function ItemTypesPage() {
  const { actor } = await requirePageAccount();
  const types = await loadItemTypesPage(actor);

  return (
    <Page title="Item types" sidebar="admin">
      <Notice kind="info">
        Projects choose which of these types they use. A type can be renamed but not removed, and
        whether it is an epic, item or subtask type can&apos;t change.
      </Notice>
      <List label="Item types">
        {types.map((type) => (
          <li key={type.id} aria-label={`Item type: ${type.name}`} className="px-4">
            <ActionForm action={changeItemTypeAction} submit="Save type">
              <input type="hidden" name="itemTypeId" value={type.id} />
              <input type="hidden" name="version" value={type.version} />
              <p className="flex flex-wrap items-center gap-2 font-medium">
                <TypeIcon icon={type.icon} name={type.name} decorative />
                {type.name}
                {type.level === "subtask" && <Badge kind="info">Subtask type</Badge>}
                {type.level === "epic" && <Badge kind="info">Epic type</Badge>}
                {type.builtIn && <Badge>Built in</Badge>}
              </p>
              <Field
                key={`${type.id}-${type.version}`}
                label={`Name of ${type.name}`}
                name="name"
                defaultValue={type.name}
                maxLength={MAX_TYPE_NAME}
              />
              <IconChoice
                key={`${type.id}-icon-${type.version}`}
                selected={type.icon}
                label={`Icon of ${type.name}`}
              />
            </ActionForm>
          </li>
        ))}
      </List>
      <Section title="Add a type">
        <ActionForm action={createItemTypeAction} submit="Add type">
          <Field label="Name" name="name" maxLength={MAX_TYPE_NAME} />
          <IconChoice selected="task" />
          <Select label="Kind" name="level" defaultValue="standard">
            <option value="standard">An item</option>
            <option value="epic">An epic, which groups items</option>
            <option value="subtask">A subtask, which belongs to an item</option>
          </Select>
        </ActionForm>
      </Section>
    </Page>
  );
}
