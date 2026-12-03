import type { Metadata } from "next";

import { DateText } from "@/components/dates";
import { Empty, List, Notice, Section } from "@/components/fields";
import { LiveRefresh } from "@/components/live-refresh";
import { PERMISSION_LABELS } from "@/components/project-labels";
import { RestartStatusMove } from "@/components/restart-status-move";
import { Page } from "@/components/signed-in-page";
import { StatusLozenge } from "@/components/status-lozenge";
import { WorkflowDiagram } from "@/components/workflow-diagram";
import { WorkflowEditor } from "@/components/workflow-editor";
import { requirePageAccount } from "@/http/current-actor";
import { loadWorkflowPage, pageKey } from "@/http/page-data";
import {
  REQUIRABLE_FIELD_LABELS,
  transitionLabel,
  type WorkflowDefinition,
} from "@/modules/workflows/workflow-rules";

export const metadata: Metadata = { title: "Workflow" };

/** The published workflow in words: its statuses and transitions with their rules. */
function WorkflowText({ definition }: { definition: WorkflowDefinition }) {
  const byId = new Map(definition.statuses.map((status) => [status.id, status]));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="workflow-statuses">
        <h3 id="workflow-statuses" className="mb-2 font-semibold">
          Statuses
        </h3>
        <List label="Statuses">
          {definition.statuses.map((status) => (
            <li key={status.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <StatusLozenge name={status.name} category={status.category} showCategory />
              {definition.initial === status.id && <span className="text-muted">New items start here</span>}
            </li>
          ))}
        </List>
      </section>
      <section aria-labelledby="workflow-transitions">
        <h3 id="workflow-transitions" className="mb-2 font-semibold">
          Transitions
        </h3>
        {definition.transitions.length === 0 ? (
          <Empty>No transitions.</Empty>
        ) : (
          <List label="Transitions">
            {definition.transitions.map((t, index) => {
              const to = byId.get(t.to);
              return (
                <li key={index} className="px-3 py-2 text-sm">
                  <p className="font-medium">{transitionLabel(t.name, to?.name ?? "")}</p>
                  <p className="text-muted">
                    From {t.from ? (byId.get(t.from)?.name ?? "a removed status") : "any status"} to{" "}
                    {to?.name}
                  </p>
                  {(t.permission || t.requiredFields.length > 0) && (
                    <ul className="mt-1 list-inside list-disc">
                      {t.permission && <li>Only people who can &quot;{PERMISSION_LABELS[t.permission]}&quot;</li>}
                      {t.requiredFields.length > 0 && (
                        <li>
                          Needs {t.requiredFields.map((field) => REQUIRABLE_FIELD_LABELS[field].toLowerCase()).join(", ")}
                        </li>
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
          </List>
        )}
      </section>
    </div>
  );
}

/**
 * A project's workflow (3.1 to 3.7, Phase 6 D15, D18). Everyone who can browse the project sees the
 * published workflow; people who administer it also get the editor, versions and the progress of
 * a status move.
 */
export default async function WorkflowPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const data = await loadWorkflowPage(actor, pageKey((await params).key));
  const { project, admin } = data;
  const job = admin?.job;
  const busy = job ? job.status === "queued" || job.status === "running" : false;

  return (
    <Page
      title="Workflow"
      width="wide"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: admin !== null,
          board: project.template !== "basic",
        },
      }}
    >
      <LiveRefresh topic={{ project: project.id }} />
      <p className="mb-4 text-sm text-muted">
        Version {data.publishedVersion}. Items move between statuses only through these transitions.
      </p>

      {admin && (busy || admin.waiting.length > 0) && (
        <Notice kind={busy ? "info" : "warning"}>
          {busy ? (
            <p>
              Moving items out of removed statuses: {job!.processed}
              {job!.total !== null && ` of ${job!.total}`} done.
            </p>
          ) : (
            <>
              <p>
                Some items are still in removed statuses:{" "}
                {admin.waiting.map((status) => `${status.name} (${status.items})`).join(", ")}.
                {job && (job.status === "failed" || job.status === "cancelled") && " The last move stopped before it finished."}
              </p>
              {job && (job.status === "failed" || job.status === "cancelled") && (
                <div className="mt-2">
                  <RestartStatusMove projectId={project.id} version={data.version} />
                </div>
              )}
            </>
          )}
        </Notice>
      )}

      {admin ? (
        <>
          {admin.draft && (
            <Notice kind="info">
              Showing the unpublished draft
              {admin.draftUpdatedByName && ` saved by ${admin.draftUpdatedByName}`}
              {admin.draftUpdatedAt && (
                <>
                  {" "}
                  on <DateText value={admin.draftUpdatedAt} time />
                </>
              )}
              . Items still use version {data.publishedVersion}.
            </Notice>
          )}
          <WorkflowEditor
            projectId={project.id}
            version={data.version}
            published={data.published}
            draft={admin.draft}
            counts={admin.counts}
            busy={busy}
          />
          <Section title="Published version">
            <WorkflowText definition={data.published} />
          </Section>
          <Section title="Versions">
            <List label="Versions">
              {admin.versions.map((version) => (
                <li key={version.version} className="px-3 py-2 text-sm">
                  Version {version.version},{" "}
                  {version.publishedByName ? `published by ${version.publishedByName}` : "the starter workflow"} on{" "}
                  <DateText value={version.publishedAt} time />
                </li>
              ))}
            </List>
          </Section>
        </>
      ) : (
        <>
          <WorkflowDiagram definition={data.published} />
          <div className="mt-6">
            <WorkflowText definition={data.published} />
          </div>
        </>
      )}
    </Page>
  );
}
