import type { Metadata } from "next";
import Link from "next/link";

import { cancelBulkEditAction } from "@/app/search/actions";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { DateText } from "@/components/dates";
import { Badge, List, Notice, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadBulkPage, pageId } from "@/http/page-data";
import { BULK_SKIP_LABELS } from "@/modules/filters/saved-filter-rules";

export const metadata: Metadata = { title: "Bulk edit" };

const STATUS = {
  queued: { label: "Waiting to start", kind: "neutral" },
  running: { label: "Running", kind: "info" },
  succeeded: { label: "Finished", kind: "success" },
  failed: { label: "Stopped by an error", kind: "danger" },
  cancelled: { label: "Cancelled", kind: "warning" },
} as const;

const FIELD_LABELS: Record<string, string> = {
  assignee: "assignee",
  priority: "priority",
  labels: "labels",
  dueDate: "due date",
  startDate: "start date",
  sprint: "sprint",
  components: "components",
  fixVersions: "fix versions",
  affectsVersions: "affects versions",
  custom: "custom fields",
  transition: "status",
};

/**
 * A bulk edit's progress and result, for the person who started it (8.6, D28, D29). Read again every
 * two seconds while it runs. Skipped items show with the reason, while the person can view them.
 */
export default async function BulkPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePageAccount();
  const job = await loadBulkPage(actor, pageId((await params).id));
  const running = job.status === "queued" || job.status === "running";
  const done = job.changed + job.skipped;
  const status = STATUS[job.status as keyof typeof STATUS] ?? STATUS.running;

  return (
    <Page
      title="Bulk edit"
      before={
        <Link href="/search" className="mb-2 inline-block text-sm text-link">
          Search
        </Link>
      }
    >
      {running && <AutoRefresh />}
      <p className="flex flex-wrap items-center gap-2">
        <Badge kind={status.kind}>{status.label}</Badge>
        <span className="text-sm text-muted">
          Started <DateText value={job.createdAt} time />
          {job.finishedAt && (
            <>
              , ended <DateText value={job.finishedAt} time />
            </>
          )}
        </span>
      </p>
      <p className="mt-3">Changing {job.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")}.</p>
      <div className="mt-4" aria-live="polite">
        <progress className="h-2 w-full max-w-md accent-accent" max={Math.max(job.total, 1)} value={done} aria-label="Progress" />
        <p className="mt-2 text-sm">
          {done} of {job.total} done: {job.changed} changed, {job.skipped} skipped
          {job.pending > 0 && `, ${job.pending} to go`}.
        </p>
      </div>
      {job.changed > 0 && (
        <p className="mt-3 text-sm">
          <Link href={`/search?bulk=${job.id}`} className="text-link">
            See the changed items
          </Link>
        </p>
      )}
      {running && !job.cancelRequested && (
        <ActionForm action={cancelBulkEditAction} submit="Cancel bulk edit">
          <input type="hidden" name="jobId" value={job.id} />
        </ActionForm>
      )}
      {job.cancelRequested && running && <Notice kind="info">Stopping after the items it is changing now.</Notice>}
      {job.skipped > 0 && (
        <Section title="Skipped">
          {job.hiddenSkipped > 0 && (
            <p className="mb-2 text-sm text-muted">
              {job.hiddenSkipped === 1 ? "1 item you can no longer view." : `${job.hiddenSkipped} items you can no longer view.`}
            </p>
          )}
          {job.skippedItems.length > 0 && (
            <List label="Skipped items">
              {job.skippedItems.map((item) => (
                <li key={item.key} className="px-4 py-2 text-sm">
                  <Link href={`/items/${item.key}`} className="mr-2 text-link">
                    {item.key}
                  </Link>
                  {item.summary}
                  <span className="block text-muted">{BULK_SKIP_LABELS[item.reason]}</span>
                </li>
              ))}
            </List>
          )}
        </Section>
      )}
    </Page>
  );
}
