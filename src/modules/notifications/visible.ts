import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  customFields,
  itemAccessRequests,
  itemComments,
  notifications,
  projects,
  sprints,
  users,
  workItems,
} from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { plainText } from "@/modules/fields/field-rules";
import { holdsOnItem } from "@/modules/permissions/item-access";
import { holdsOnProject } from "@/modules/permissions/project-access";
import { readRichText } from "@/modules/work-items/content";
import { formatItemKey } from "@/modules/work-items/item-rules";

import { cut, EXCERPT, oneLine } from "./notification-rules";

const actor = alias(users, "notice_actor");
const requester = alias(users, "notice_requester");

/**
 * The notices a person may see now (D15): about items they can view, sprints of projects they can
 * browse, and open access requests they may still answer, as the project's Requests list and its
 * answer rules decide (Phase 5 C6). A notice about a deleted comment is gone with it. The list, the
 * count, opening and email all use this, so they always agree.
 */
export function visibleTo(userId: string): SQL {
  const user = sql`${userId}::uuid`;
  const item = sql`${notifications.itemId}`;
  const viewsItem = holdsOnItem(user, item, "project.browse");
  const answers = sql`(
    exists (
      select 1 from item_access_requests r join users q on q.id = r.requester_user_id
      where r.id = ${notifications.accessRequestId} and r.state = 'open' and q.status = 'active'
        and not ${holdsOnItem(sql`q.id`, sql`r.item_id`, "project.browse")}
    ) and (
      ${holdsOnProject(user, sql`${notifications.projectId}`, "project.administer")}
      or (
        exists (select 1 from work_item_restrictions wr where wr.item_id = ${item} and wr.set_by_user_id = ${user})
        and ${holdsOnItem(user, item, "items.edit")}
      )
    )
  )`;
  return sql`(
    case
      when ${notifications.kind} in ('sprint_started', 'sprint_completed')
        then ${holdsOnProject(user, sql`${notifications.projectId}`, "project.browse")}
      when ${notifications.kind} = 'access_requested' then ${answers}
      when ${notifications.kind} = 'bulk_changed' then ${bulkSeen(user)}
      else ${viewsItem}
    end
    and (${notifications.commentId} is null or exists (
      select 1 from item_comments c where c.id = ${notifications.commentId} and c.deleted_at is null
    ))
  )`;
}

/** A bulk edit notice shows while the reader can view one of its changed items (Phase 14 C5). */
function bulkSeen(user: SQL): SQL {
  return sql`exists (
    select 1 from bulk_edit_items b
    where b.job_id = ${notifications.bulkJobId} and b.outcome = 'changed'
      and ${holdsOnItem(user, sql`b.item_id`, "project.browse")}
  )`;
}

/** How many of a bulk edit's changed items the reader can view. */
function bulkCount(user: SQL): SQL<number | null> {
  return sql<number | null>`case when ${notifications.bulkJobId} is null then null else (
    select count(*)::int from bulk_edit_items b
    where b.job_id = ${notifications.bulkJobId} and b.outcome = 'changed'
      and ${holdsOnItem(user, sql`b.item_id`, "project.browse")}
  ) end`;
}

type Scope = { unreadOnly?: boolean; where?: SQL };

const inScope = (userId: string, scope: Scope) =>
  and(
    eq(notifications.userId, userId),
    scope.unreadOnly ? isNull(notifications.readAt) : undefined,
    scope.where,
    visibleTo(userId),
  )!;

/** The IDs of unread notices the person may see, up to a limit. */
export async function unreadIds(tx: Transaction, userId: string, options: { limit?: number } = {}): Promise<string[]> {
  const query = tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(inScope(userId, { unreadOnly: true }))
    .$dynamic();
  const rows = await (options.limit ? query.limit(options.limit) : query);
  return rows.map(({ id }) => id);
}

/** Notices the person may see, newest first, with what the list and email show. */
export async function selectVisible(
  tx: Transaction,
  userId: string,
  options: Scope & { limit: number },
) {
  const user = sql`${userId}::uuid`;
  const rows = await tx
    .select({
      id: notifications.id,
      kind: notifications.kind,
      projectKey: projects.key,
      projectName: projects.name,
      number: workItems.number,
      // Admins are asked about items they may not view (C4).
      summary: sql<string | null>`case when ${notifications.itemId} is not null and ${holdsOnItem(user, sql`${notifications.itemId}`, "project.browse")} then ${workItems.summary} end`,
      administers: holdsOnProject(user, sql`${notifications.projectId}`, "project.administer"),
      sprintName: sprints.name,
      bulkJobId: notifications.bulkJobId,
      bulkCount: bulkCount(user),
      actor: actor.name,
      requester: requester.name,
      commentId: notifications.commentId,
      commentBody: itemComments.body,
      commentSchema: itemComments.bodySchema,
      fields: notifications.fields,
      dueDate: notifications.dueDate,
      readAt: notifications.readAt,
      updatedAt: notifications.updatedAt,
    })
    .from(notifications)
    .innerJoin(projects, eq(projects.id, notifications.projectId))
    .leftJoin(workItems, eq(workItems.id, notifications.itemId))
    .leftJoin(sprints, eq(sprints.id, notifications.sprintId))
    .leftJoin(actor, eq(actor.id, notifications.actorUserId))
    .leftJoin(itemAccessRequests, eq(itemAccessRequests.id, notifications.accessRequestId))
    .leftJoin(requester, eq(requester.id, itemAccessRequests.requesterUserId))
    .leftJoin(itemComments, eq(itemComments.id, notifications.commentId))
    .where(inScope(userId, options))
    .orderBy(sql`${notifications.updatedAt} desc`, sql`${notifications.id} desc`)
    .limit(options.limit);

  // Custom fields are named by their current name (Phase 10 D10).
  const fieldIds = [
    ...new Set(
      rows.flatMap((row) => row.fields.filter((f) => f.startsWith("custom-field:")).map((f) => f.slice(13))),
    ),
  ];
  const customNames: Record<string, string> = fieldIds.length
    ? Object.fromEntries(
        (
          await tx
            .select({ id: customFields.id, name: customFields.name })
            .from(customFields)
            .where(inArray(customFields.id, fieldIds))
        ).map((row) => [row.id, row.name]),
      )
    : {};

  return rows.map(({ commentBody, commentSchema, administers, number, ...row }) => {
    const key = number === null ? null : formatItemKey(row.projectKey, number);
    const body = commentBody === null ? null : readRichText(commentSchema, commentBody);
    const itemPath = key ? `/items/${key}` : `/projects/${row.projectKey}`;
    let path: string;
    if (row.kind === "access_requested" && administers) path = `/projects/${row.projectKey}/settings/requests`;
    else if (row.kind === "bulk_changed") path = `/search?bulk=${row.bulkJobId}`;
    else if (row.kind === "sprint_started" || row.kind === "sprint_completed") path = `/projects/${row.projectKey}`;
    else path = `${itemPath}${row.commentId ? `#comment-${row.commentId}` : ""}`;
    return {
      ...row,
      key,
      customNames,
      // Shown in the app only, never emailed (D21).
      excerpt: body ? cut(oneLine(plainText(body)), EXCERPT) || null : null,
      path,
    };
  });
}

export type VisibleNotification = Awaited<ReturnType<typeof selectVisible>>[number];
