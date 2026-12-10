import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { auditEvents, groups, projects, sbus, users, workItems } from "@/db/schema";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { csvLine, CSV_BOM } from "@/modules/import-export/csv";
import { itemFilter } from "@/modules/permissions/item-access";
import { requirePermission, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { projectFilter } from "@/modules/permissions/project-access";
import { requireSbuPermission, sbusWith } from "@/modules/permissions/sbu-access";
import { formatItemKey } from "@/modules/work-items/item-rules";

import type { AuditEventName } from "./audit-event-definitions";
import { AUDIT_DETAIL_LABELS, AUDIT_EVENT_LABELS, AUDIT_HIDDEN_LABELS } from "./audit-labels";
import {
  AUDIT_EXPORT_LIMIT,
  AUDIT_PAGE_SIZE,
  encodeCursor,
  filtersUsed,
  kindPatterns,
  type AuditCursor,
  type AuditFilter,
} from "./audit-rules";
import { writeAuditEvent } from "./write-audit-event";

/** Organization admins see every event; SBU admins their own SBU's (16.3, Phase 20 D8). */
export type AuditScope = { type: "organization" } | { type: "sbu"; sbuId: string };

type Kind = "user" | "sbu" | "group" | "project" | "work_item";

/** Detail fields that hold IDs, and what kind of thing each names. */
const ID_FIELDS: Record<string, Kind> = {
  userId: "user",
  userIds: "user",
  reporterUserId: "user",
  authorUserId: "user",
  loggedByUserId: "user",
  groupIds: "group",
  projectId: "project",
  projectIds: "project",
  toProjectId: "project",
  fromProjectId: "project",
  itemId: "work_item",
  sourceItemId: "work_item",
};

/** Detail fields that name an item's key. Shown only when the viewer can view that item (C2). */
const ITEM_KEY_FIELDS = new Set(["fromKey", "toKey"]);
/** Detail fields that name a project's key. Shown only when the viewer can browse that project. */
const PROJECT_KEY_PAIR = new Set(["from", "to"]);

export type AuditEntry = {
  id: string;
  at: Date;
  event: string;
  label: string;
  actor: { id: string | null; label: string };
  sbu: string | null;
  target: { type: string; id: string; label: string };
  details: { label: string; value: string }[];
};

export type AuditListing = { entries: AuditEntry[]; older?: string; newer?: string };

async function authorize(tx: Transaction, actor: Actor | null, scope: AuditScope): Promise<AuthorizedUser> {
  if (scope.type === "organization") return requirePermission(tx, actor, "audit.view");
  return (await requireSbuPermission(tx, actor, scope.sbuId, "sbu.view-audit")).user;
}

const utcDay = (value: string) => sql`(${value}::date)::timestamp at time zone 'UTC'`;

function conditions(user: AuthorizedUser, scope: AuditScope, filter: AuditFilter): SQL {
  const parts: (SQL | undefined)[] = [
    eq(auditEvents.organizationId, user.organizationId),
    scope.type === "sbu" ? eq(auditEvents.sbuId, scope.sbuId) : undefined,
    scope.type === "organization" && filter.sbuId ? eq(auditEvents.sbuId, filter.sbuId) : undefined,
    filter.from ? sql`${auditEvents.occurredAt} >= ${utcDay(filter.from)}` : undefined,
    filter.to ? sql`${auditEvents.occurredAt} < ${utcDay(filter.to)} + interval '1 day'` : undefined,
    filter.kind === "system"
      ? eq(auditEvents.actorType, "system")
      : filter.kind
        ? or(...kindPatterns(filter.kind).map((pattern) => sql`${auditEvents.event} like ${pattern}`))
        : undefined,
    filter.actorUserId ? eq(auditEvents.actorUserId, filter.actorUserId) : undefined,
    // The thing itself, or a person or item named in the details. IDs are UUIDs, so text matching
    // can't find part of another value.
    filter.targetId
      ? or(
          eq(auditEvents.targetId, filter.targetId),
          sql`${auditEvents.details}::text like ${`%"${filter.targetId}"%`}`,
        )
      : undefined,
  ];
  return and(...parts.filter((part) => part !== undefined))!;
}

// Microseconds, so paging never skips or repeats events written in the same millisecond.
const exactTime = sql<string>`to_char(${auditEvents.occurredAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function selectRows(tx: Transaction, where: SQL, cursor: AuditCursor | undefined, limit: number) {
  const position = sql`(${auditEvents.occurredAt}, ${auditEvents.id})`;
  const at = cursor && sql`(${cursor.at}::timestamptz, ${cursor.id}::uuid)`;
  const newer = cursor?.direction === "newer";
  const rows = await tx
    .select({
      id: auditEvents.id,
      at: exactTime,
      occurredAt: auditEvents.occurredAt,
      event: auditEvents.event,
      actorUserId: auditEvents.actorUserId,
      sbuId: auditEvents.sbuId,
      targetType: auditEvents.targetType,
      targetId: auditEvents.targetId,
      details: auditEvents.details,
    })
    .from(auditEvents)
    .where(and(where, at ? (newer ? sql`${position} > ${at}` : sql`${position} < ${at}`) : undefined))
    .orderBy(
      ...(newer
        ? [asc(auditEvents.occurredAt), asc(auditEvents.id)]
        : [desc(auditEvents.occurredAt), desc(auditEvents.id)]),
    )
    .limit(limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return { rows: newer ? page.reverse() : page, more };
}

type Row = Awaited<ReturnType<typeof selectRows>>["rows"][number];

/** Every ID the rows name, by kind. */
function collectIds(rows: Row[]): Map<Kind, Set<string>> {
  const ids = new Map<Kind, Set<string>>();
  const add = (kind: Kind, id: unknown) => {
    if (typeof id !== "string") return;
    if (!ids.has(kind)) ids.set(kind, new Set());
    ids.get(kind)!.add(id);
  };
  for (const row of rows) {
    add("user", row.actorUserId);
    add("sbu", row.sbuId);
    if (row.targetType === "user" || row.targetType === "sbu" || row.targetType === "group" || row.targetType === "project" || row.targetType === "work_item") {
      add(row.targetType, row.targetId);
    }
    for (const [key, value] of Object.entries(row.details)) {
      const kind = key === "principalId" ? principalKind(row.details) : ID_FIELDS[key];
      if (!kind) continue;
      for (const id of Array.isArray(value) ? value : [value]) add(kind, id);
    }
  }
  return ids;
}

function principalKind(details: Record<string, unknown>): Kind | undefined {
  const type = details.principalType;
  return type === "user" || type === "group" || type === "sbu" ? type : undefined;
}

type Labeler = {
  label: (kind: Kind, id: string) => string;
  /** Whether the viewer may see this item or project, so keys written in details may be shown. */
  mayView: (kind: "project" | "work_item", id: string) => boolean;
};

/**
 * Names for everything the rows mention, only where the viewer may see the thing today through the
 * same access rules as every other read path (C2). An item or project the viewer can't open, and
 * one that doesn't exist, are named alike, by kind only.
 */
async function resolveLabels(tx: Transaction, user: AuthorizedUser, ids: Map<Kind, Set<string>>): Promise<Labeler> {
  const labels = new Map<string, string>();
  const viewable = new Set<string>();
  const list = (kind: Kind) => [...(ids.get(kind) ?? [])];

  const people = list("user");
  if (people.length > 0) {
    for (const row of await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.organizationId, user.organizationId), inArray(users.id, people)))) {
      labels.set(row.id, row.name);
    }
  }

  const sbuIds = list("sbu");
  if (sbuIds.length > 0) {
    // SBU names are visible to everyone in the organization.
    for (const row of await tx
      .select({ id: sbus.id, name: sbus.name })
      .from(sbus)
      .where(and(eq(sbus.organizationId, user.organizationId), inArray(sbus.id, sbuIds)))) {
      labels.set(row.id, row.name);
    }
  }

  const groupIds = list("group");
  if (groupIds.length > 0) {
    const organizationGroups = user.permissions.has("groups.manage") ? sql`${groups.sbuId} is null` : sql`false`;
    for (const row of await tx
      .select({ id: groups.id, name: groups.name })
      .from(groups)
      .where(
        and(
          eq(groups.organizationId, user.organizationId),
          inArray(groups.id, groupIds),
          or(organizationGroups, sql`${groups.sbuId} in ${sbusWith(user, "sbu.manage-groups")}`),
        ),
      )) {
      labels.set(row.id, row.name);
    }
  }

  const projectIds = list("project");
  if (projectIds.length > 0) {
    for (const row of await tx
      .select({ id: projects.id, key: projects.key })
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          inArray(projects.id, projectIds),
          projectFilter(user.id, "project.browse"),
        ),
      )) {
      labels.set(row.id, row.key);
      viewable.add(row.id);
    }
  }

  const itemIds = list("work_item");
  if (itemIds.length > 0) {
    for (const row of await tx
      .select({ id: workItems.id, key: projects.key, number: workItems.number })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .where(
        and(
          eq(workItems.organizationId, user.organizationId),
          inArray(workItems.id, itemIds),
          itemFilter(user.id, "project.browse"),
        ),
      )) {
      labels.set(row.id, formatItemKey(row.key, row.number));
      viewable.add(row.id);
    }
  }

  return {
    label: (kind, id) => labels.get(id) ?? AUDIT_HIDDEN_LABELS[kind],
    mayView: (_kind, id) => viewable.has(id),
  };
}

function detailValue(
  key: string,
  value: unknown,
  row: Row,
  labeler: Labeler,
): string | undefined {
  const details = row.details;
  const kind = key === "principalId" ? principalKind(details) : ID_FIELDS[key];
  if (value === null) return key === "principalId" ? "Everyone" : "None";
  if (kind) {
    return (Array.isArray(value) ? value : [value]).map((id) => labeler.label(kind, String(id))).join(", ") || "Nobody";
  }
  // An item key, written in the details when something moved: only for a viewer of that item.
  if (ITEM_KEY_FIELDS.has(key)) {
    return row.targetType === "work_item" && labeler.mayView("work_item", row.targetId)
      ? String(value)
      : AUDIT_HIDDEN_LABELS.work_item;
  }
  // A project key: only for a viewer of that project. A deleted project's key is its own record.
  if (key === "key" || (PROJECT_KEY_PAIR.has(key) && row.event === "projects.key-changed")) {
    if (row.event === "projects.deleted") return String(value);
    return row.targetType === "project" && labeler.mayView("project", row.targetId)
      ? String(value)
      : AUDIT_HIDDEN_LABELS.project;
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    const everyText = value.every((item) => typeof item === "string" && !/^[0-9a-f]{8}-/.test(item));
    return everyText ? value.join(", ") || "None" : String(value.length);
  }
  return String(value);
}

function toEntry(row: Row, labeler: Labeler): AuditEntry {
  const known = row.targetType as Kind;
  const named = ["user", "sbu", "group", "project", "work_item"].includes(row.targetType);
  return {
    id: row.id,
    at: row.occurredAt,
    event: row.event,
    label: AUDIT_EVENT_LABELS[row.event as AuditEventName] ?? row.event,
    actor: row.actorUserId
      ? { id: row.actorUserId, label: labeler.label("user", row.actorUserId) }
      : { id: null, label: "Auralith Project Hub" },
    sbu: row.sbuId ? labeler.label("sbu", row.sbuId) : null,
    target: {
      type: row.targetType,
      id: row.targetId,
      label: named ? labeler.label(known, row.targetId) : (AUDIT_HIDDEN_LABELS[row.targetType] ?? "Something"),
    },
    details: Object.entries(row.details)
      .filter(([key]) => key in AUDIT_DETAIL_LABELS)
      .map(([key, value]) => ({ label: AUDIT_DETAIL_LABELS[key], value: detailValue(key, value, row, labeler) }))
      .filter((detail): detail is { label: string; value: string } => detail.value !== undefined),
  };
}

/** One screen of the audit log, newest first, with places for "Older" and "Newer" (D9). */
export async function listAuditEvents(
  database: Database,
  actor: Actor | null,
  input: { scope: AuditScope; filter: AuditFilter; cursor?: AuditCursor },
): Promise<AuditListing> {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor, input.scope);
    const where = conditions(user, input.scope, input.filter);
    const { rows, more } = await selectRows(tx, where, input.cursor, AUDIT_PAGE_SIZE);
    const labeler = await resolveLabels(tx, user, collectIds(rows));
    const first = rows[0];
    const last = rows.at(-1);
    const newerExists = input.cursor && (input.cursor.direction === "older" || more);
    const olderExists = input.cursor?.direction === "newer" || more;
    return {
      entries: rows.map((row) => toEntry(row, labeler)),
      older: olderExists && last ? encodeCursor(last.at, last.id) : undefined,
      newer: newerExists && first ? encodeCursor(first.at, first.id) : undefined,
    };
  });
}

const CSV_HEADER = ["Time (UTC)", "Event", "Code", "By", "SBU", "About", "About ID", "Details"];

export type AuditExportResult = { outcome: "ok"; csv: string; rows: number } | { outcome: "too-many"; limit: number };

/**
 * Up to 5,000 events as CSV, with the same filter, labels and hiding as the screen (D11). Past that
 * it is refused, with no count. The export itself is audited, with the row count and which filters
 * were set, never their values.
 */
export async function exportAuditEvents(
  database: Database,
  actor: Actor | null,
  input: { scope: AuditScope; filter: AuditFilter },
): Promise<AuditExportResult> {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor, input.scope);
    const { rows, more } = await selectRows(
      tx,
      conditions(user, input.scope, input.filter),
      undefined,
      AUDIT_EXPORT_LIMIT,
    );
    if (more) return { outcome: "too-many", limit: AUDIT_EXPORT_LIMIT };
    const labeler = await resolveLabels(tx, user, collectIds(rows));
    let csv = CSV_BOM + csvLine(CSV_HEADER, false);
    for (const entry of rows.map((row) => toEntry(row, labeler))) {
      csv += csvLine([
        entry.at.toISOString(),
        entry.label,
        entry.event,
        entry.actor.label,
        entry.sbu ?? "",
        entry.target.label,
        entry.target.id,
        entry.details.map((detail) => `${detail.label}: ${detail.value}`).join("; "),
      ]);
    }
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "auditing.exported",
      actor: { type: "user", userId: user.id },
      target:
        input.scope.type === "sbu"
          ? { type: "sbu", id: input.scope.sbuId }
          : { type: "organization", id: user.organizationId },
      details: { rows: rows.length, filters: filtersUsed(input.filter), scope: input.scope.type },
      sbuId: input.scope.type === "sbu" ? input.scope.sbuId : null,
      requestId: actor?.requestId,
    });
    return { outcome: "ok", csv, rows: rows.length };
  });
}
