import type { Metadata } from "next";
import Link from "next/link";

import { Empty, Section } from "@/components/fields";
import { PERMISSION_LABELS, TEMPLATE_LABELS } from "@/components/project-labels";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Project" };

/** A project's summary, for anyone who can browse it (Phase 4). Work items come in Phase 5. */
export default async function ProjectPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const project = await loadProjectPage(actor, pageKey((await params).key));
  const mayAdminister = project.permissions.includes("project.administer");

  return (
    <Page
      title={project.name}
      sidebar={{
        project: { key: project.key, name: project.name, color: project.color, mayAdminister },
      }}
    >
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="font-medium text-muted">Key</dt>
        <dd>{project.key}</dd>
        <dt className="font-medium text-muted">SBU</dt>
        <dd>
          <Link href={`/sbus/${project.sbuId}`} className="text-link">
            {project.sbuName}
          </Link>
        </dd>
        <dt className="font-medium text-muted">Lead</dt>
        <dd>{project.leadName}</dd>
        <dt className="font-medium text-muted">Template</dt>
        <dd>{TEMPLATE_LABELS[project.template].name}</dd>
      </dl>
      {project.description && (
        <Section title="About">
          <p className="whitespace-pre-line">{project.description}</p>
        </Section>
      )}
      <Section title="Work items">
        <Empty>No work items yet.</Empty>
      </Section>
      <Section title="What you can do here">
        <ul className="list-inside list-disc text-sm">
          {project.permissions.map((permission) => (
            <li key={permission}>{PERMISSION_LABELS[permission]}</li>
          ))}
        </ul>
      </Section>
    </Page>
  );
}
