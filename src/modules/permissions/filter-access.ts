import { sql, type SQL } from "drizzle-orm";

import { dashboards, savedFilters } from "@/db/schema";

import { inGroup, projectAccess } from "./project-access";

/**
 * Whether a person may open something they own or that is shared with them: a share to a group or
 * SBU they belong to, or a project they can browse. A group of an SBU counts only while they belong
 * to the SBU (12.8). The only definition of what a share reaches, for saved filters and dashboards.
 */
function readableShared(userId: string, owner: SQL, shares: "saved_filter_shares" | "dashboard_shares", target: SQL): SQL {
  const user = sql`${userId}::uuid`;
  const column = sql.raw(shares === "saved_filter_shares" ? "filter_id" : "dashboard_id");
  return sql`(${owner} = ${user} or exists (
    select 1 from ${sql.raw(shares)} s
    where s.${column} = ${target} and (
      (s.group_id is not null and ${inGroup(sql`s.group_id`, user)})
      or (s.sbu_id is not null and exists (select 1 from sbu_memberships m where m.sbu_id = s.sbu_id and m.user_id = ${user}))
      or (s.project_id is not null and exists (
        select 1 from ${projectAccess(user, sql`s.project_id`)} a where a.project_id = s.project_id and a.permission = 'project.browse'
      ))
    )
  ))`;
}

/**
 * The saved filters a person may open (8.4, Phase 14 D20, D21): their own, and those shared with
 * them. Opening a filter gives no access to items: it runs under the reader's own (`README.md` 6).
 */
export function readableFilter(userId: string): SQL {
  return readableShared(userId, sql`${savedFilters.ownerUserId}`, "saved_filter_shares", sql`${savedFilters.id}`);
}

/**
 * The dashboards a person may open (14.2, Phase 16 D15): exactly as saved filters. Opening one gives
 * no access to items: each gadget runs under the viewer's own (D17).
 */
export function readableDashboard(userId: string): SQL {
  return readableShared(userId, sql`${dashboards.ownerUserId}`, "dashboard_shares", sql`${dashboards.id}`);
}
