-- Phase 6. Written by hand: triggers, seed rows and the backfill that Drizzle can't express.
-- 0009 then makes work_items.status_id NOT NULL.

-- Published workflow versions are append-only (3.7, D2), like work_item_history (0006).
CREATE FUNCTION "refuse_workflow_version_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow_versions is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "workflow_versions_append_only_row" BEFORE UPDATE OR DELETE ON "workflow_versions"
FOR EACH ROW EXECUTE FUNCTION "refuse_workflow_version_change"();
--> statement-breakpoint
CREATE TRIGGER "workflow_versions_append_only_truncate" BEFORE TRUNCATE ON "workflow_versions"
FOR EACH STATEMENT EXECUTE FUNCTION "refuse_workflow_version_change"();
--> statement-breakpoint

-- Resolutions for the organization, as `ensureOrganization` makes them for a new one (C5).
-- The values match `workflow-rules.ts`; a test checks they agree.
INSERT INTO "resolutions" ("organization_id", "name", "rank")
SELECT o."id", r."name", r."rank"
FROM "organizations" o
CROSS JOIN (VALUES ('Done', 1), ('Won''t do', 2), ('Duplicate', 3), ('Cannot reproduce', 4)) AS r ("name", "rank");
--> statement-breakpoint

-- Each existing project gets its template's starter workflow as version 1 (1.3, D4, D20), as
-- `applyStarterWorkflow` makes it for a new one. The values match `workflow-rules.ts`; a test checks.
INSERT INTO "workflows" ("organization_id", "project_id")
SELECT p."organization_id", p."id" FROM "projects" p;
--> statement-breakpoint
INSERT INTO "workflow_statuses" ("organization_id", "workflow_id", "name", "category", "position", "is_initial")
SELECT w."organization_id", w."id", s."name", s."category", s."position", s."position" = 0
FROM "workflows" w
JOIN "projects" p ON p."id" = w."project_id"
JOIN (VALUES
  ('software', 'Backlog', 'todo', 0),
  ('software', 'Selected', 'todo', 1),
  ('software', 'In progress', 'in_progress', 2),
  ('software', 'In review', 'in_progress', 3),
  ('software', 'Done', 'done', 4),
  ('basic', 'To do', 'todo', 0),
  ('basic', 'In progress', 'in_progress', 1),
  ('basic', 'Done', 'done', 2)
) AS s ("starter", "name", "category", "position")
  ON s."starter" = CASE WHEN p."template" = 'basic' THEN 'basic' ELSE 'software' END;
--> statement-breakpoint
-- One "from any" transition into each status.
INSERT INTO "workflow_transitions" ("organization_id", "workflow_id", "to_status_id")
SELECT s."organization_id", s."workflow_id", s."id" FROM "workflow_statuses" s;
--> statement-breakpoint
-- Version 1's snapshot, in the shape of `WorkflowDefinition`.
INSERT INTO "workflow_versions" ("organization_id", "workflow_id", "version", "definition")
SELECT w."organization_id", w."id", 1, jsonb_build_object(
  'initial', (SELECT s."id"::text FROM "workflow_statuses" s WHERE s."workflow_id" = w."id" AND s."is_initial"),
  'statuses', (
    SELECT jsonb_agg(jsonb_build_object('id', s."id"::text, 'name', s."name", 'category', s."category") ORDER BY s."position")
    FROM "workflow_statuses" s WHERE s."workflow_id" = w."id"
  ),
  'transitions', (
    SELECT jsonb_agg(jsonb_build_object(
      'from', NULL, 'to', t."to_status_id"::text, 'name', '', 'permission', NULL, 'requiredFields', '[]'::jsonb
    ) ORDER BY s."position")
    FROM "workflow_transitions" t JOIN "workflow_statuses" s ON s."id" = t."to_status_id"
    WHERE t."workflow_id" = w."id"
  )
)
FROM "workflows" w;
--> statement-breakpoint

-- Every existing item starts in its workflow's initial status, with no history row: nobody changed
-- it (Phase 5 C1, D20).
UPDATE "work_items" i
SET "status_id" = s."id"
FROM "workflows" w
JOIN "workflow_statuses" s ON s."workflow_id" = w."id" AND s."is_initial"
WHERE w."project_id" = i."project_id";
