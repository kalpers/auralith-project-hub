import { and, eq, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { projects, recentViews, users, workItems } from "@/db/schema";
import { logger } from "@/infrastructure/logging/logger";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import { itemFilter } from "@/modules/permissions/item-access";
import { projectFilter } from "@/modules/permissions/project-access";

import { MAX_RECENT_VIEWS, VIEW_REFRESH_SECONDS } from "./home-rules";

/**
 * Remembers that someone opened an item or a project (15.1, Phase 17 D5, C1): IDs and a time, kept
 * for their Home only. Run after a page's own read, never inside it, and never failing the page.
 * Only what the person can view now is remembered.
 */
export async function recordView(
  database: Database,
  actor: Actor | null,
  kind: "item" | "project",
  targetId: string,
): Promise<void> {
  if (!actor) return;
  try {
    await withTransaction(database, async (tx) => {
      const [user] = await tx
        .select({ organizationId: users.organizationId })
        .from(users)
        .where(and(eq(users.id, actor.userId), eq(users.status, "active")));
      if (!user) return;
      const [target] =
        kind === "item"
          ? await tx
              .select({ id: workItems.id })
              .from(workItems)
              .where(
                and(
                  eq(workItems.id, targetId),
                  eq(workItems.organizationId, user.organizationId),
                  itemFilter(actor.userId, "project.browse"),
                ),
              )
          : await tx
              .select({ id: projects.id })
              .from(projects)
              .where(
                and(
                  eq(projects.id, targetId),
                  eq(projects.organizationId, user.organizationId),
                  projectFilter(actor.userId, "project.browse"),
                ),
              );
      if (!target) return;
      // A repeat view within a minute changes nothing.
      const written = await tx
        .insert(recentViews)
        .values({ organizationId: user.organizationId, userId: actor.userId, kind, targetId })
        .onConflictDoUpdate({
          target: [recentViews.userId, recentViews.kind, recentViews.targetId],
          set: { viewedAt: sql`clock_timestamp()` },
          setWhere: sql`${recentViews.viewedAt} < clock_timestamp() - make_interval(secs => ${VIEW_REFRESH_SECONDS})`,
        })
        .returning({ id: recentViews.id });
      if (written.length === 0) return;
      await tx.execute(sql`
        delete from recent_views where id in (
          select id from recent_views where user_id = ${actor.userId}
          order by viewed_at desc, id desc offset ${MAX_RECENT_VIEWS})`);
    });
  } catch (error) {
    logger.error("Remembering a view failed", { error });
  }
}
