import type { Metadata } from "next";
import Link from "next/link";

import { Badge, Empty, List, Section } from "@/components/fields";
import { LiveRefresh } from "@/components/live-refresh";
import { CreateComponentForm, EditComponentForm } from "@/components/release-forms";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadComponentsPage, pageKey } from "@/http/page-data";
import { releaseSearchText } from "@/modules/releases/release-rules";

export const metadata: Metadata = { title: "Components" };

/**
 * A project's components (1.5, Phase 15 D1 to D3, D18): each with its description, default
 * assignee and the count of items the reader can see. People who administer the project manage them.
 */
export default async function ComponentsPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const data = await loadComponentsPage(actor, pageKey((await params).key));
  const { project } = data;

  return (
    <Page
      title="Components"
      width="wide"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.mayAdminister,
          board: project.template !== "basic",
        },
      }}
    >
      <LiveRefresh topic={{ project: project.id }} />
      <p className="text-sm text-muted">
        Components divide a project into parts. A new item with a component goes to its default
        assignee when no one else is chosen.
      </p>

      <Section title="Components">
        {data.components.length === 0 ? (
          <Empty>This project has no components.</Empty>
        ) : (
          <List label="Components">
            {data.components.map((component) => (
              <li key={component.id} className="px-3 py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{component.name}</p>
                    {component.description && (
                      <p className="text-sm break-words whitespace-pre-line">{component.description}</p>
                    )}
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
                      Default assignee: {component.defaultAssignee ? component.defaultAssignee.name : "None"}
                      {component.defaultAssignee && !component.defaultAssignee.assignable && (
                        <Badge kind="warning">Can&apos;t be assigned</Badge>
                      )}
                    </p>
                  </div>
                  {component.items === 0 ? (
                    <span className="text-sm text-muted">No items</span>
                  ) : (
                    <Link
                      href={`/search?q=${encodeURIComponent(releaseSearchText(project.key, "component", component.name))}`}
                      className="text-sm text-link"
                    >
                      {component.items} {component.items === 1 ? "item" : "items"}
                    </Link>
                  )}
                </div>
                {data.mayManage && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-sm text-link">Edit {component.name}</summary>
                    <EditComponentForm
                      projectId={project.id}
                      componentId={component.id}
                      version={component.version}
                      values={{
                        name: component.name,
                        description: component.description,
                        defaultAssignee: component.defaultAssignee,
                      }}
                    />
                  </details>
                )}
              </li>
            ))}
          </List>
        )}
      </Section>

      {data.mayManage && (
        <Section title="Add a component">
          <CreateComponentForm projectId={project.id} />
        </Section>
      )}
    </Page>
  );
}
