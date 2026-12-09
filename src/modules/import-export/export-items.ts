import { and, count, eq, gt, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { auditEvents } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { searchForExport, type ColumnInfo, type ResultRow, type SearchInput, type FilterProblem } from "@/modules/search/item-search";

import { CSV_BOM, csvLine } from "./csv";

export const EXPORTS_PER_MINUTE = 10;

/** One cell as text, the value the list shows (Phase 19 D6). Dates are ISO 8601, lists use "; ". */
export function exportCell(column: string, row: ResultRow): string {
  const day = (value: string | null) => value ?? "";
  const instant = (value: Date | string | null) => (value ? new Date(value).toISOString() : "");
  switch (column) {
    case "key":
      return row.key;
    case "project":
      return row.projectKey;
    case "type":
      return row.typeName;
    case "summary":
      return row.summary;
    case "status":
      return row.statusName;
    case "resolution":
      return row.resolutionName ?? "";
    case "priority":
      return row.priorityName;
    case "assignee":
      return row.assigneeName ?? "";
    case "reporter":
      return row.reporterName;
    case "label":
      return row.labels.join("; ");
    case "sprint":
      return row.sprintName ?? "";
    case "component":
      return row.components.join("; ");
    case "fix version":
      return row.fixVersions.join("; ");
    case "affects version":
      return row.affectsVersions.join("; ");
    // Only keys the reader can view reach the row (C1).
    case "parent":
      return row.parentKey ?? "";
    case "epic":
      return row.epicKey ?? "";
    case "restricted":
      return row.restricted ? "Restricted" : "";
    case "estimate":
      return row.estimate === null || row.estimate === undefined ? "" : String(row.estimate);
    case "due":
      return day(row.dueDate);
    case "start":
      return day(row.startDate);
    case "created":
      return instant(row.createdAt);
    case "updated":
      return instant(row.updatedAt);
    default:
      return column.startsWith("field:") ? (row.custom[column.slice(6)] ?? "") : "";
  }
}

export type ExportResult =
  | { outcome: "ok"; csv: string; rows: number; fileName: string }
  | { outcome: "error"; problem: FilterProblem }
  | { outcome: "too-many"; limit: number };

/**
 * The CSV of a list as the reader sees it (17.1, Phase 19 D1 to D7): the filter's items they can
 * view, with the columns shown, the key first. Dates are ISO 8601, cells that would run as a
 * spreadsheet formula are guarded (C3), and no description, comment or file name is included (C4).
 * Ten exports a minute per person, counted from the audit log; each is audited with counts and
 * column names only.
 */
export async function exportItems(database: Database, actor: Actor | null, input: SearchInput): Promise<ExportResult> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [{ recent }] = await tx
      .select({ recent: count() })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, user.organizationId),
          eq(auditEvents.actorUserId, user.id),
          eq(auditEvents.event, "items.exported"),
          gt(auditEvents.occurredAt, sql`now() - interval '1 minute'`),
        ),
      );
    if (recent >= EXPORTS_PER_MINUTE) throw new AppError("rate_limited");
  });
  const found = await searchForExport(database, actor, input);
  if (found.outcome !== "ok") return found;
  const columns: ColumnInfo[] = found.columns.some((column) => column.id === "key")
    ? found.columns
    : [{ id: "key", label: "Key", sortable: true, sortField: "key" }, ...found.columns];
  const lines = [csvLine(columns.map((column) => column.label), false)];
  for (const row of found.rows) lines.push(csvLine(columns.map((column) => exportCell(column.id, row))));
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "items.exported",
      actor: { type: "user", userId: user.id },
      target: found.projectId ? { type: "project", id: found.projectId } : { type: "organization", id: user.organizationId },
      details: { rows: found.rows.length, columns: columns.map((column) => column.id) },
      requestId: actor?.requestId,
    });
  });
  const date = new Date().toISOString().slice(0, 10);
  return {
    outcome: "ok",
    csv: CSV_BOM + lines.join(""),
    rows: found.rows.length,
    fileName: `${found.projectKey ?? "search"}-${date}.csv`,
  };
}
