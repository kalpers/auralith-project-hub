import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { codeHostRepositoryProjects } from "@/db/schema";
import { defineJobKind } from "@/infrastructure/jobs/job-definitions";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { ChangedItems, isConnected } from "./linking";

/**
 * After a repository is disconnected from a project (Phase 23 D13): its links to that project's
 * items are deleted, then whatever no project uses any more. Batched, one transaction each
 * (`README.md` 7.7). Stops at once if the repository is connected to the project again.
 */

export const DISCONNECT_JOB = "code-hosts.disconnect";
const BATCH = 500;

const LINKS = [
  { table: "code_host_commit_items", parent: "code_host_commits", column: "commit_id" },
  { table: "code_host_branch_items", parent: "code_host_branches", column: "branch_id" },
  { table: "code_host_pull_request_items", parent: "code_host_pull_requests", column: "pull_request_id" },
] as const;

/** Deletes up to BATCH links of each kind from the repository to the project's items. */
async function removeProjectLinks(tx: Transaction, repositoryId: string, projectId: string, changed: ChangedItems) {
  let removed = 0;
  for (const link of LINKS) {
    const rows = await tx.execute<{ item_id: string; parent_id: string | null }>(sql`
      with doomed as (
        select l.${sql.raw(link.column)} as parent_row, l.item_id
        from ${sql.raw(link.table)} l
        join ${sql.raw(link.parent)} p on p.id = l.${sql.raw(link.column)}
        join work_items i on i.id = l.item_id
        where p.repository_id = ${repositoryId} and i.project_id = ${projectId}
        limit ${BATCH}
      ), gone as (
        delete from ${sql.raw(link.table)} l using doomed d
        where l.${sql.raw(link.column)} = d.parent_row and l.item_id = d.item_id
        returning l.item_id
      )
      select distinct g.item_id, i.parent_id from gone g join work_items i on i.id = g.item_id
    `);
    removed += rows.length;
    changed.add(...rows.map((row) => ({ itemId: row.item_id, projectId, parentId: row.parent_id })));
  }
  return removed;
}

/**
 * Deletes up to BATCH commits, branches and pull requests of the repository that nothing links to,
 * or all of them once no project is connected.
 */
async function removeUnused(tx: Transaction, repositoryId: string): Promise<number> {
  const all = !(await isConnected(tx, repositoryId));
  let removed = 0;
  for (const link of LINKS) {
    const unused = all ? sql`true` : sql`not exists (select 1 from ${sql.raw(link.table)} l where l.${sql.raw(link.column)} = p.id)`;
    const rows = await tx.execute<{ id: string }>(sql`
      delete from ${sql.raw(link.parent)} where id in (
        select p.id from ${sql.raw(link.parent)} p where p.repository_id = ${repositoryId} and ${unused} limit ${BATCH}
      ) returning id
    `);
    removed += rows.length;
  }
  return removed;
}

const input = z.strictObject({ repositoryId: z.uuid(), projectId: z.uuid() });
const counts = z.strictObject({ removed: z.number().int().nonnegative() });

const disconnect = defineJobKind({
  input,
  cursor: counts,
  result: counts,
  step: async ({ tx, input, cursor }) => {
    const done = (removed: number) => ({ processed: removed, done: true as const, result: { removed: (cursor?.removed ?? 0) + removed } });
    // Connected again while this ran: what is left belongs to the new connection.
    const [again] = await tx
      .select({ projectId: codeHostRepositoryProjects.projectId })
      .from(codeHostRepositoryProjects)
      .where(
        and(
          eq(codeHostRepositoryProjects.repositoryId, input.repositoryId),
          eq(codeHostRepositoryProjects.projectId, input.projectId),
        ),
      );
    if (again) return done(0);

    const changed = new ChangedItems();
    let removed = await removeProjectLinks(tx, input.repositoryId, input.projectId, changed);
    if (removed === 0) removed = await removeUnused(tx, input.repositoryId);
    await changed.announce(tx);
    if (removed === 0) return done(0);
    return { processed: removed, done: false, cursor: { removed: (cursor?.removed ?? 0) + removed } };
  },
});

export const codeHostJobKinds = { [DISCONNECT_JOB]: disconnect };
