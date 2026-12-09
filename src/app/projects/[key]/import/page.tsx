import type { Metadata } from "next";
import Link from "next/link";

import { Empty, List, Notice } from "@/components/fields";
import { DateText } from "@/components/dates";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadImportsPage, pageKey } from "@/http/page-data";
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from "@/modules/import-export/import-rules";

import { UploadForm } from "./upload-form";

export const metadata: Metadata = { title: "Import items" };

/**
 * Import CSV (17.2, Phase 19 D8): for people who can create items in the project. Choosing a file
 * reads it on the server; nothing is created until it has been checked and started.
 */
export default async function ImportPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const { project, imports } = await loadImportsPage(actor, key);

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
      <p className="mb-4 max-w-prose">
        Create items in {project.name} from a CSV file: a header row, then one item per row, up to{" "}
        {IMPORT_MAX_ROWS.toLocaleString("en-US")} rows and {IMPORT_MAX_BYTES / 1024 / 1024} MB. You match the columns to
        fields and check the file before anything is created.
      </p>
      {imports.project.archived ? (
        <Notice kind="info">This project is archived, so items can&apos;t be imported into it.</Notice>
      ) : (
        <UploadForm projectKey={project.key} />
      )}
      <h2 className="mt-8 mb-2 text-lg font-semibold">Recent imports</h2>
      {imports.runs.length === 0 ? (
        <Empty>No imports yet.</Empty>
      ) : (
        <List label="Recent imports">
          {imports.runs.map((run) => (
            <li key={run.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <Link href={`/projects/${project.key}/import/${run.id}`} className="text-link">
                <DateText value={run.createdAt} />
              </Link>
              <span>{run.rowCount} rows</span>
              <span className="text-muted">
                {run.state === "done" ? `${run.created} created, ${run.failed} failed` : run.state}
              </span>
            </li>
          ))}
        </List>
      )}
    </Page>
  );
}
