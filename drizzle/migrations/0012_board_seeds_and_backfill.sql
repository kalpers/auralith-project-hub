-- Phase 7. Written by hand: the backfill Drizzle can't express (D19).
-- 0013 then makes work_items.rank NOT NULL.

-- Each existing Scrum and Kanban project gets its board, as `applyStarterBoard` makes it for a new
-- one (D2, D3). Basic projects get none (1.3). Kanban boards hide Done items after 14 days (4.7).
INSERT INTO "boards" ("organization_id", "project_id", "kind", "hide_done_after_days")
SELECT p."organization_id", p."id", p."template", CASE WHEN p."template" = 'kanban' THEN 14 END
FROM "projects" p
WHERE p."template" IN ('scrum', 'kanban');
--> statement-breakpoint
-- One column per live status, in workflow order, named after it (D3).
INSERT INTO "board_columns" ("organization_id", "board_id", "name", "position")
SELECT b."organization_id", b."id", s."name",
  (row_number() OVER (PARTITION BY b."id" ORDER BY s."position", s."name") - 1)::integer
FROM "boards" b
JOIN "workflows" w ON w."project_id" = b."project_id"
JOIN "workflow_statuses" s ON s."workflow_id" = w."id" AND s."removed_at" IS NULL;
--> statement-breakpoint
INSERT INTO "board_column_statuses" ("board_id", "column_id", "status_id")
SELECT b."id", c."id", s."id"
FROM "boards" b
JOIN "workflows" w ON w."project_id" = b."project_id"
JOIN "workflow_statuses" s ON s."workflow_id" = w."id" AND s."removed_at" IS NULL
JOIN "board_columns" c ON c."board_id" = b."id" AND c."name" = s."name";
--> statement-breakpoint

-- Every item gets an evenly spaced rank in its project, in item number order (D15, D19): five
-- base-62 digits without trailing zeros, as `fixedKey(value, 5)` in `rank.ts` writes them.
WITH "numbered" AS (
  SELECT i."id",
    row_number() OVER (PARTITION BY i."project_id" ORDER BY i."number") AS "n",
    count(*) OVER (PARTITION BY i."project_id") AS "total"
  FROM "work_items" i
), "valued" AS (
  SELECT "id", "n" * (916132832 / ("total" + 1)) AS "v" FROM "numbered"
)
UPDATE "work_items" i
SET "rank" = rtrim(
  substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (v."v" / 14776336 % 62)::integer + 1, 1) ||
  substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (v."v" / 238328 % 62)::integer + 1, 1) ||
  substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (v."v" / 3844 % 62)::integer + 1, 1) ||
  substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (v."v" / 62 % 62)::integer + 1, 1) ||
  substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (v."v" % 62)::integer + 1, 1),
  '0')
FROM "valued" v
WHERE v."id" = i."id";
--> statement-breakpoint

-- When each item's status last changed (D17, D19): its latest status history, otherwise when it
-- was made, since items start in their workflow's initial status.
UPDATE "work_items" i
SET "status_changed_at" = coalesce(
  (SELECT max(h."occurred_at") FROM "work_item_history" h
   WHERE h."item_id" = i."id" AND h."field" IN ('status', 'status-moved')),
  i."created_at");
