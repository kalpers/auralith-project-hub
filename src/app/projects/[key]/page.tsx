import type { Metadata } from "next";
import Link from "next/link";

import { DateText } from "@/components/dates";
import { Empty, LinkButton, List, Notice, Section } from "@/components/fields";
import { TypeIcon } from "@/components/item-icons";
import { PERMISSION_LABELS, TEMPLATE_LABELS } from "@/components/project-labels";
import { Page } from "@/components/signed-in-page";
import { StatusLozenge } from "@/components/status-lozenge";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Project" };

/** A project's summary, for anyone who can browse it (Phase 4), with recently updated items. */
export default async function ProjectPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, recent } = await loadProjectPage(actor, pageKey((await params).key));
  const mayAdminister = project.permissions.includes("project.administer");

  return (
    <Page
      title={project.name}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister,
          board: project.template !== "basic",
        },
      }}
    >
      {project.archivedAt && (
        <Notice kind="warning">
          This project is archived: it is read only and hidden from pickers.
          {mayAdminister && (
            <>
              {" "}
              <Link href={`/projects/${project.key}/settings/lifecycle`} className="text-link">
                Restore it
              </Link>
              .
            </>
          )}
        </Notice>
      )}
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
      <Section title="Recently updated items">
        {recent.total === 0 ? (
          <Empty>No work items yet.</Empty>
        ) : (
          <List label="Recently updated items">
            {recent.items.slice(0, 5).map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <TypeIcon icon={item.typeIcon} name={item.typeName} />
                <Link href={`/items/${item.key}`} className="text-link">
                  {item.key}
                </Link>
                <span className="min-w-0 flex-1 break-words">{item.summary}</span>
                <StatusLozenge name={item.statusName} category={item.statusCategory} />
                <span className="text-muted">
                  <DateText value={item.updatedAt} />
                </span>
              </li>
            ))}
          </List>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <LinkButton href={`/projects/${project.key}/items`}>
            {recent.total === 1 ? "See the item" : `See all ${recent.total} items`}
          </LinkButton>
          {project.permissions.includes("items.create") && (
            <LinkButton kind="primary" href={`/projects/${project.key}/items/new`}>
              Create item
            </LinkButton>
          )}
        </div>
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
