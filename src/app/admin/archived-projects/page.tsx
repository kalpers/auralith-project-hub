import type { Metadata } from "next";

import { deleteProjectAction } from "@/app/projects/lifecycle-actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Empty, Field, List, Notice } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadArchivedProjectsPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Archived projects" };

/**
 * Archived projects, for organization admins who may delete them (1.6, Phase 18 C3, D5). Each shows
 * its key, name, SBU and how many items it holds, nothing about the items. Deleting needs the key
 * typed, runs as a background job and can't be undone.
 */
export default async function ArchivedProjectsPage() {
  const { actor } = await requirePageAccount();
  const projects = await loadArchivedProjectsPage(actor);

  return (
    <Page title="Archived projects" sidebar="admin">
      <Notice kind="info">
        You can delete an archived project for good here. That removes the project and all of its items, with
        their history, comments and files. It gives you no access to them, and it can&apos;t be undone.
      </Notice>
      {projects.length === 0 ? (
        <Empty>No project is archived.</Empty>
      ) : (
        <List label="Archived projects">
          {projects.map((project) => (
            <li key={project.id} className="px-4 py-3">
              <p className="font-medium break-words">
                {project.key} · {project.name}
              </p>
              <p className="text-sm text-muted">
                {project.sbuName} · archived <DateText value={project.archivedAt} /> · {project.items}{" "}
                {project.items === 1 ? "item" : "items"}
              </p>
              {project.deleting ? (
                <p role="status" className="mt-2 text-sm">
                  Being deleted. It disappears from this list when it is done.
                </p>
              ) : (
                <ActionForm action={deleteProjectAction} submit="Delete permanently">
                  <input type="hidden" name="projectId" value={project.id} />
                  <Field
                    label={`Type ${project.key} to confirm`}
                    name="confirmKey"
                    required
                    autoComplete="off"
                    maxLength={10}
                  />
                </ActionForm>
              )}
            </li>
          ))}
        </List>
      )}
    </Page>
  );
}
