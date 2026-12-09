import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { cancelImportAction, checkImportAction, startImportAction } from "@/app/projects/import-actions";
import { ActionForm } from "@/components/action-form";
import { Notice, Select } from "@/components/fields";
import { PollRefresh } from "@/components/poll-refresh";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadImportPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Import items" };

/**
 * One import (17.2, Phase 19 D9): match columns to fields, check the file (a dry run that creates
 * nothing), start it, then follow it. Shown to its starter and the project's administrators; anyone
 * else gets the same not found as for a missing import.
 */
export default async function ImportRunPage({ params }: { params: Promise<{ key: string; runId: string }> }) {
  const { actor } = await requirePageAccount();
  const { runId } = await params;
  if (!z.uuid().safeParse(runId).success) notFound();
  const { run, project } = await loadImportPage(actor, runId);
  const busy = run.state === "checking" || run.state === "running";
  const editable = (run.state === "uploaded" || run.state === "checked") && run.mayAct;

  return (
    <Page
      title={`Import items · ${project.name}`}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.permissions.includes("project.administer"),
          board: project.template !== "basic",
        },
      }}
    >
      {busy && <PollRefresh />}
      <p className="mb-4">
        {run.rowCount} {run.rowCount === 1 ? "row" : "rows"} in the file.{" "}
        <Link href={`/projects/${run.projectKey}/import`} className="text-link">
          All imports
        </Link>
      </p>

      {busy && run.progress && (
        <Notice kind="info">
          {run.state === "checking" ? "Checking" : "Importing"}: {run.progress.done} of {run.progress.total} rows.
        </Notice>
      )}

      {run.state === "done" && (
        <Notice kind={run.failed > 0 ? "warning" : "success"}>
          {run.created} {run.created === 1 ? "item" : "items"} created
          {run.failed > 0 ? `, ${run.failed} ${run.failed === 1 ? "row" : "rows"} failed.` : "."}{" "}
          <Link href={`/projects/${run.projectKey}/items`} className="text-link">
            See the items
          </Link>
        </Notice>
      )}
      {run.state === "cancelled" && <Notice kind="info">This import was cancelled. {run.created} items had been created.</Notice>}
      {run.state === "failed" && <Notice kind="danger">This import stopped because the file or your access changed.</Notice>}
      {run.hasFailedFile && (
        <p className="mb-4">
          <a href={`/api/import/${run.id}/failed`} download className="text-link">
            Download the failed rows
          </a>{" "}
          (kept for 7 days).
        </p>
      )}

      {run.state === "checked" && run.checked && (
        <Notice kind={run.checked.failed > 0 ? "warning" : "success"}>
          Checked: {run.checked.ok} {run.checked.ok === 1 ? "row" : "rows"} would be created
          {run.checked.failed > 0 ? `, ${run.checked.failed} would fail and be left out.` : "."} Nothing has been created.
        </Notice>
      )}

      {(run.state === "uploaded" || run.state === "checked" || busy) && (
        <section aria-labelledby="mapping">
          <h2 id="mapping" className="mb-2 text-lg font-semibold">
            Match columns to fields
          </h2>
          {editable ? (
            <ActionForm action={checkImportAction} submit={run.state === "checked" ? "Check again" : "Check the file"} kind="secondary">
              <input type="hidden" name="runId" value={run.id} />
              <div className="grid w-full gap-3 sm:grid-cols-2">
                {run.header.map((name, index) => (
                  <Select key={index} label={`Column ${index + 1}: ${name || "(no name)"}`} name={`column-${index}`} defaultValue={run.mapping[String(index)] ?? ""}>
                    <option value="">Don&apos;t import</option>
                    {run.targets.map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.label}
                      </option>
                    ))}
                  </Select>
                ))}
              </div>
            </ActionForm>
          ) : (
            <ul className="mb-4 list-disc pl-5 text-sm">
              {run.header.map((name, index) => (
                <li key={index}>
                  {name || "(no name)"} → {run.targets.find((target) => target.id === run.mapping[String(index)])?.label ?? "not imported"}
                </li>
              ))}
            </ul>
          )}
          {run.preview.length > 0 && (
            <div className="mb-4 overflow-x-auto" role="region" aria-label="Preview of the first rows" tabIndex={0}>
              <table className="w-full text-left text-sm">
                <caption className="mb-1 text-left text-muted">The first {run.preview.length} rows</caption>
                <thead>
                  <tr>
                    {run.header.map((name, index) => (
                      <th key={index} scope="col" className="border-b border-control px-2 py-1">
                        {name || "(no name)"}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {run.preview.map((row, at) => (
                    <tr key={at}>
                      {run.header.map((_, index) => (
                        <td key={index} className="max-w-64 truncate border-b border-control px-2 py-1">
                          {row[index] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {run.problemCount > 0 && (
        <section aria-labelledby="problems" className="mb-4">
          <h2 id="problems" className="mb-2 text-lg font-semibold">
            Problems ({run.problemCount})
          </h2>
          <ul className="list-disc pl-5 text-sm">
            {run.problems.map((problem, at) => (
              <li key={at}>
                Row {problem.row}
                {problem.columnName ? `, column ${problem.columnName}` : ""}: {problem.message}
              </li>
            ))}
          </ul>
          {run.problemCount > run.problems.length && <p className="mt-1 text-sm text-muted">Only the first {run.problems.length} are shown.</p>}
        </section>
      )}

      {run.state === "checked" && run.mayAct && run.checked && run.checked.ok > 0 && (
        <ActionForm action={startImportAction} submit="Start the import">
          <input type="hidden" name="runId" value={run.id} />
          <input type="hidden" name="requestKey" value={`start-${run.id}`} />
        </ActionForm>
      )}
      {run.mayCancel && (
        <ActionForm action={cancelImportAction} submit="Cancel the import" kind="danger">
          <input type="hidden" name="runId" value={run.id} />
          <input type="hidden" name="projectKey" value={run.projectKey} />
        </ActionForm>
      )}
    </Page>
  );
}
