-- Phase 9. Written by hand: data changes Drizzle can't express.

-- Epic becomes its own level (6.1, C2). Only built-in Epic types move; added types keep the level
-- they were made with.
UPDATE "item_types" SET "level" = 'epic' WHERE "built_in" = 'epic';
--> statement-breakpoint

-- Built-in link types for the organization, as `ensureOrganization` makes them for a new one (2.6,
-- D7). The values match `BUILT_IN_LINK_TYPES` in `item-rules.ts`; a test checks they agree.
INSERT INTO "link_types" ("organization_id", "built_in", "name", "outward", "inward", "symmetric")
SELECT o."id", t."built_in", t."name", t."outward", t."inward", t."symmetric"
FROM "organizations" o
CROSS JOIN (VALUES
  ('blocks', 'Blocks', 'blocks', 'is blocked by', false),
  ('relates', 'Relates', 'relates to', 'relates to', true),
  ('duplicates', 'Duplicates', 'duplicates', 'is duplicated by', false),
  ('clones', 'Clones', 'clones', 'is cloned from', false)
) AS t ("built_in", "name", "outward", "inward", "symmetric");
