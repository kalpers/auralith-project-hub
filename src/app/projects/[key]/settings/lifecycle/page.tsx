import type { Metadata } from "next";
import Link from "next/link";

import {
  archiveProjectAction,
  changeProjectKeyAction,
  restoreProjectAction,
} from "@/app/projects/lifecycle-actions";
import { ActionForm } from "@/components/action-form";
import { Field, Notice, Section } from "@/components/fields";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectLifecyclePage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Archive, key and trash" };

/**
 * Archiving, the key and the trash (1.6, 1.7, Phase 18), for people who administer the project. An
 * archived project can't be changed and is hidden from pickers; only an organization admin can delete
 * it for good, and they never see its items.
 */
export default async function ProjectLifecyclePage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project } = await loadProjectLifecyclePage(actor, pageKey((await params).key));
  const archived = project.archivedAt !== null;

  return (
    <Page
      title={`Settings · ${project.name}`}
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
      <SettingsTabs projectKey={project.key} current="/lifecycle" openRequests={0} board={project.template !== "basic"} />

      <Section title="Archive">
        {archived ? (
          <>
            <Notice kind="warning">
              This project is archived. Nothing in it can be changed, and it is hidden from pickers. Restore it
              to work in it again.
            </Notice>
            <ActionForm action={restoreProjectAction} submit="Restore the project">
              <input type="hidden" name="projectId" value={project.id} />
            </ActionForm>
          </>
        ) : (
          <>
            <p>
              An archived project is read only and hidden from pickers and Home. It can be restored. Archiving is
              refused while a sprint is active or work on the project is still running.
            </p>
            <ActionForm action={archiveProjectAction} submit="Archive the project" kind="danger">
              <input type="hidden" name="projectId" value={project.id} />
            </ActionForm>
          </>
        )}
      </Section>

      {!archived && (
        <Section title="Key">
          <p>
            The key is <strong>{project.key}</strong>. Change it and the old key keeps leading to this project
            and its items. The old key can&apos;t be given to another project.
          </p>
          <ActionForm action={changeProjectKeyAction} submit="Change the key">
            <input type="hidden" name="projectId" value={project.id} />
            <input type="hidden" name="version" value={project.version} />
            <Field
              label="New key"
              name="newKey"
              required
              minLength={2}
              maxLength={10}
              pattern="[A-Za-z]{2,10}"
              hint="2 to 10 letters. Capitals are used."
            />
          </ActionForm>
        </Section>
      )}

      <Section title="Trash">
        <p>
          Deleted items stay in the trash for 30 days.{" "}
          <Link href={`/projects/${project.key}/trash`} className="text-link">
            Open the trash
          </Link>
        </p>
      </Section>
    </Page>
  );
}
