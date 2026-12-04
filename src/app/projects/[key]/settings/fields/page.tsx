import type { Metadata } from "next";

import { Notice } from "@/components/fields";
import { ProjectFieldsEditor } from "@/components/project-fields-editor";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectFieldsPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Fields" };

/** The custom fields each item type uses, for people who administer the project (7.2, 7.3, Phase 10 D12). */
export default async function ProjectFieldsPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, setup } = await loadProjectFieldsPage(actor, pageKey((await params).key));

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
      <SettingsTabs
        projectKey={project.key}
        current="/fields"
        openRequests={project.openRequests}
        board={project.template !== "basic"}
      />
      <h2 className="mb-3 text-lg font-semibold">Fields</h2>
      <Notice kind="info">
        Choose the custom fields each item type shows, in order, and which must be filled when an item
        is created. Removing a field hides its values on this project&apos;s items; adding it back shows
        them again. Organization administrators create the fields.
      </Notice>
      {setup.fields.length === 0 ? (
        <Notice kind="warning">The organization has no custom fields yet.</Notice>
      ) : (
        <ProjectFieldsEditor projectId={project.id} types={setup.types} fields={setup.fields} />
      )}
    </Page>
  );
}
