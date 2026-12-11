import { sql } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "@/infrastructure/transactions/with-transaction";

/** Item changes, sent by commands (D17). */
export const ITEM_CHANNEL = "auralith_items";
/** Access changes, sent by database triggers (D18, migration 0006). */
export const ACCESS_CHANNEL = "auralith_access";

/**
 * "restricted" also covers a restriction changed or removed: who may see the item changed.
 * "development" is new GitHub activity on the item (Phase 23 D20), which only its own screen shows.
 */
export const ITEM_CHANGES = ["created", "updated", "restricted", "development"] as const;
export type ItemChange = (typeof ITEM_CHANGES)[number];

export const itemEventSchema = z.strictObject({
  projectId: z.uuid(),
  itemId: z.uuid(),
  /** So a parent's screen hears about its subtasks. */
  parentId: z.uuid().nullable(),
  change: z.enum(ITEM_CHANGES),
});
export type ItemEvent = z.infer<typeof itemEventSchema>;

/**
 * A change to a whole project that open screens show: a published workflow (Phase 6 D17), the
 * board's settings (Phase 7 D20), its sprints (Phase 8 D18), its custom fields (Phase 10 D19), or
 * its versions and components (Phase 15 D26).
 */
export const PROJECT_CHANGES = ["workflow", "board", "sprint", "fields", "versions", "components", "archived"] as const;
export const projectEventSchema = z.strictObject({
  projectId: z.uuid(),
  change: z.enum(PROJECT_CHANGES),
});
export type ProjectEvent = z.infer<typeof projectEventSchema>;

/** A change to one person's own things that their other open tabs show: their dashboards (Phase 16 D30). */
export const USER_CHANGES = ["dashboards"] as const;
export const userEventSchema = z.strictObject({
  userId: z.uuid(),
  change: z.enum(USER_CHANGES),
});
export type UserEvent = z.infer<typeof userEventSchema>;

/**
 * Tells open streams an item changed. Called inside the command's transaction: PostgreSQL delivers
 * the notice only when it commits, and never for a rollback (`README.md` 7.4). IDs only.
 */
export async function announceItemChange(tx: Transaction, event: ItemEvent): Promise<void> {
  await tx.execute(sql`select pg_notify(${ITEM_CHANNEL}, ${JSON.stringify(itemEventSchema.parse(event))})`);
}

/** Tells a project's open streams it changed, after commit, as `announceItemChange`. IDs only. */
export async function announceProjectChange(tx: Transaction, event: ProjectEvent): Promise<void> {
  await tx.execute(
    sql`select pg_notify(${ITEM_CHANNEL}, ${JSON.stringify(projectEventSchema.parse(event))})`,
  );
}

/** Tells a person's own open streams their things changed, after commit. IDs only. */
export async function announceUserChange(tx: Transaction, event: UserEvent): Promise<void> {
  await tx.execute(sql`select pg_notify(${ITEM_CHANNEL}, ${JSON.stringify(userEventSchema.parse(event))})`);
}
