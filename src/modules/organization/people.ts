import { and, asc, eq, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { projects, sbuMemberships, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { projectFilter } from "@/modules/permissions/project-access";

/**
 * Active people by name or email (Phase 4 C5): for those who administer an SBU, a group or a
 * project. At least 2 characters, at most 10 results, name and email only.
 */
export async function searchPeople(database: Database, actor: Actor | null, query: string) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const manages = user.permissions.has("groups.manage") || user.permissions.has("sbus.manage");
    if (!manages) {
      const [sbuAdmin] = await tx
        .select({ id: sbuMemberships.id })
        .from(sbuMemberships)
        .where(and(eq(sbuMemberships.userId, user.id), eq(sbuMemberships.role, "admin")))
        .limit(1);
      const [administers] = sbuAdmin
        ? [sbuAdmin]
        : await tx
            .select({ id: projects.id })
            .from(projects)
            .where(projectFilter(user.id, "project.administer"))
            .limit(1);
      if (!administers) throw new AppError("forbidden");
    }

    const text = query.trim();
    if ([...text].length < 2) return [];
    const pattern = `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
    return tx
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.organizationId, user.organizationId),
          eq(users.status, "active"),
          or(sql`lower(${users.name}) like ${pattern}`, sql`${users.email} like ${pattern}`),
        ),
      )
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
      .limit(10);
  });
}
