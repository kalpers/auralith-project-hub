import type { Metadata } from "next";
import Link from "next/link";

import { dismissAccessRequestAction } from "@/app/items/actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Badge, Empty, List } from "@/components/fields";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadAccessRequestsPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Access requests" };

/**
 * Open requests for access to items, for people who administer the project (12.7, D25). The summary
 * shows only when the administrator can view the item.
 */
export default async function AccessRequestsPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, requests } = await loadAccessRequestsPage(actor, pageKey((await params).key));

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
      <SettingsTabs projectKey={project.key} current="/requests" openRequests={project.openRequests}
        board={project.template !== "basic"}
      />
      <h2 className="mb-3 text-lg font-semibold">Access requests</h2>
      {requests.length === 0 ? (
        <Empty>No open requests.</Empty>
      ) : (
        <List label="Access requests">
          {requests.map((request) => (
            <li key={request.id} aria-label={`Request: ${request.requesterName}, ${request.key}`} className="px-3 py-2 text-sm">
              <p>
                <span className="font-medium">{request.requesterName}</span> asked for{" "}
                <span className="font-medium">{request.key}</span>
                {request.summary && <>: {request.summary}</>} on <DateText value={request.createdAt} />
              </p>
              <p className="mt-1 flex flex-wrap gap-1.5">
                {request.restricted && <Badge kind="warning">Restricted item</Badge>}
                {!request.requesterHasProject && <Badge>Can&apos;t browse the project</Badge>}
              </p>
              {request.note && <p className="mt-1 whitespace-pre-line">{request.note}</p>}
              <p className="mt-1 text-muted">
                {request.requesterHasProject ? (
                  request.restricted ? (
                    <>
                      The item is restricted. Whoever restricted it can add them, or you can
                      remove the restriction under{" "}
                      <Link href={`/projects/${project.key}/settings/restricted`} className="text-link">
                        Restricted items
                      </Link>
                      .
                    </>
                  ) : (
                    "They can already browse the project."
                  )
                ) : (
                  <>
                    Give them a role under{" "}
                    <Link href={`/projects/${project.key}/settings`} className="text-link">
                      Details and access
                    </Link>
                    .
                  </>
                )}
              </p>
              <ActionForm action={dismissAccessRequestAction} submit="Dismiss">
                <input type="hidden" name="requestId" value={request.id} />
              </ActionForm>
            </li>
          ))}
        </List>
      )}
    </Page>
  );
}
