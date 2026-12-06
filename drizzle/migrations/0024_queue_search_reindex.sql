-- Phase 14. Written by hand: data Drizzle can't generate.

-- Existing items and comments get their search entries from a background job per organization
-- (8.2, Phase 14 D13), 200 rows a batch, rather than inside this migration. Until it finishes,
-- searches for words show "The search index is being built". Running it again is safe.
INSERT INTO "background_jobs" ("organization_id", "kind", "input")
SELECT o."id", 'search.reindex', '{}'::jsonb
FROM "organizations" o;
