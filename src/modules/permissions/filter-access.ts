import { sql, type SQL } from "drizzle-orm";

import { savedFilters } from "@/db/schema";

import { inGroup, projectAccess } from "./project-access";

/**
 * The saved filters a person may open (8.4, Phase 14 D20, D21): their own, and those shared with a
 * group or SBU they belong to, or a project they can browse. A group of an SBU counts only while
 * they belong to the SBU (12.8). Opening a filter gives no access to items: it runs under the
 * reader's own (`README.md` 6). The only definition of filter access.
 */
export function readableFilter(userId: string): SQL {
  const user = sql`${userId}::uuid`;
  return sql`(${savedFilters.ownerUserId} = ${user} or exists (
    select 1 from saved_filter_shares s
    where s.filter_id = ${savedFilters.id} and (
      (s.group_id is not null and ${inGroup(sql`s.group_id`, user)})
      or (s.sbu_id is not null and exists (select 1 from sbu_memberships m where m.sbu_id = s.sbu_id and m.user_id = ${user}))
      or (s.project_id is not null and exists (
        select 1 from ${projectAccess(user, sql`s.project_id`)} a where a.project_id = s.project_id and a.permission = 'project.browse'
      ))
    )
  ))`;
}
