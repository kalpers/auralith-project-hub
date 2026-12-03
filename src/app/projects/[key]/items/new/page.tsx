import { randomUUID } from "node:crypto";

import type { Metadata } from "next";
import Link from "next/link";

import { CreateItemForm } from "@/components/create-item-form";
import { Notice } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadCreateItemPage, pageKey, pageText } from "@/http/page-data";

export const metadata: Metadata = { title: "Create item" };

/** Create an item, or with `?parent=KEY-1` a subtask of it, for people with "create items" (D8). */
export default async function CreateItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ parent?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const parentKey = pageText((await searchParams).parent, 40);
  const { project, options } = await loadCreateItemPage(actor, key, parentKey);
  const { parent } = options;

  return (
    <Page
      title={parent ? `Create a subtask of ${parent.key}` : "Create item"}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.permissions.includes("project.administer"),
          board: project.template !== "basic",
        },
      }}
      before={
        parent && (
          <p className="mb-2 text-sm">
            <Link href={`/items/${parent.key}`} className="text-link">
              {parent.key}: {parent.summary}
            </Link>
          </p>
        )
      }
    >
      {options.types.length === 0 ? (
        <Notice kind="warning">
          This project has no {parent ? "subtask" : "item"} types turned on. A project
          administrator can turn them on in the project&apos;s settings.
        </Notice>
      ) : (
        <CreateItemForm
          projectId={options.project.id}
          parentId={parent?.id ?? null}
          requestKey={randomUUID()}
          types={options.types}
          priorities={options.priorities}
          mayAssign={options.mayAssign}
          mayRestrict={options.mayRestrict}
          estimateUnit={options.project.estimateUnit}
        />
      )}
      {parent && (
        <p className="text-sm text-muted">
          A subtask can be seen by the same people as {parent.key}.
        </p>
      )}
    </Page>
  );
}
