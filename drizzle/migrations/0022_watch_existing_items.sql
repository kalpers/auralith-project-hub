-- Phase 13. Written by hand: data Drizzle can't generate.

-- Existing items get the watchers they would have had (11.1, Phase 13 D5): active reporters,
-- current assignees and comment authors. A watch gives no access; every notice checks access.
INSERT INTO "item_watches" ("organization_id", "user_id", "item_id", "state")
SELECT DISTINCT i."organization_id", p."user_id", i."id", 'watching'
FROM "work_items" i
CROSS JOIN LATERAL (
  SELECT i."reporter_user_id" AS "user_id"
  UNION SELECT i."assignee_user_id"
  UNION SELECT c."author_user_id" FROM "item_comments" c WHERE c."item_id" = i."id"
) p
JOIN "users" u ON u."id" = p."user_id" AND u."status" = 'active'
ON CONFLICT DO NOTHING;
