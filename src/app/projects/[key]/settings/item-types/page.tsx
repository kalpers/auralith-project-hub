import type { Metadata } from "next";

import { setProjectItemTypesAction } from "@/app/items/actions";
import { ActionForm } from "@/components/action-form";
import { Checkbox, Notice } from "@/components/fields";
import { TypeIcon } from "@/components/item-icons";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectItemTypesPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Item types" };

/** The item types a project uses, for people who administer it (D2). */
export default async function ProjectItemTypesPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, types } = await loadProjectItemTypesPage(actor, pageKey((await params).key));

  return (
    <Page
      title={`${project.name}: settings`}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: true,
          board: project.template !== "basic",
        },
      }}
    >
      <SettingsTabs projectKey={project.key} current="/item-types" openRequests={project.openRequests}
        board={project.template !== "basic"}
      />
      <h2 className="mb-3 text-lg font-semibold">Item types</h2>
      <Notice kind="info">
        Turning a type off stops new items of that type. Items that already have it keep it. Keep at
        least one type that isn&apos;t a subtask type.
      </Notice>
      <ActionForm action={setProjectItemTypesAction} submit="Save item types">
        <input type="hidden" name="projectId" value={project.id} />
        <input type="hidden" name="version" value={types.version} />
        {(["standard", "subtask"] as const).map((level) => (
          <fieldset key={level} className="w-full">
            <legend className="mb-1 text-sm font-semibold">
              {level === "standard" ? "Items" : "Subtasks"}
            </legend>
            {types.types
              .filter((type) => type.level === level)
              .map((type) => (
                <Checkbox
                  key={`${type.id}-${type.enabled}`}
                  name="itemTypeId"
                  value={type.id}
                  defaultChecked={type.enabled}
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <TypeIcon icon={type.icon} name={type.name} decorative />
                      {type.name}
                      {type.items > 0 && (
                        <span className="text-muted">
                          ({type.items === 1 ? "1 item" : `${type.items} items`})
                        </span>
                      )}
                    </span>
                  }
                />
              ))}
          </fieldset>
        ))}
      </ActionForm>
    </Page>
  );
}
