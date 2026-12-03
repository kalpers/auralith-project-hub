-- Phase 5. Written by hand: triggers and seed rows that Drizzle can't express.

-- Item history is append-only (9.3, D20), like audit_events (0001).
CREATE FUNCTION "refuse_history_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'work_item_history is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "work_item_history_append_only_row" BEFORE UPDATE OR DELETE ON "work_item_history"
FOR EACH ROW EXECUTE FUNCTION "refuse_history_change"();
--> statement-breakpoint
CREATE TRIGGER "work_item_history_append_only_truncate" BEFORE TRUNCATE ON "work_item_history"
FOR EACH STATEMENT EXECUTE FUNCTION "refuse_history_change"();
--> statement-breakpoint

-- Anything access depends on tells the web process, which rechecks open live streams (D18).
-- The notice holds nothing. PostgreSQL sends it only if the change commits, once per transaction.
CREATE FUNCTION "notify_access_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('auralith_access', '');
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "users_access_change" AFTER UPDATE OF "status", "organization_id" OR DELETE ON "users"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "user_sessions_access_change" AFTER UPDATE OF "ended_at", "expires_at" OR DELETE ON "user_sessions"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "organizations_access_change" AFTER UPDATE OF "require_two_step" ON "organizations"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "two_step_credentials_access_change" AFTER UPDATE OR DELETE ON "two_step_credentials"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "sbu_memberships_access_change" AFTER INSERT OR UPDATE OR DELETE ON "sbu_memberships"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "groups_access_change" AFTER UPDATE OR DELETE ON "groups"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "group_memberships_access_change" AFTER INSERT OR UPDATE OR DELETE ON "group_memberships"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "project_role_grants_access_change" AFTER INSERT OR UPDATE OR DELETE ON "project_role_grants"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "project_role_permissions_access_change" AFTER INSERT OR UPDATE OR DELETE ON "project_role_permissions"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "work_item_restrictions_access_change" AFTER INSERT OR UPDATE OR DELETE ON "work_item_restrictions"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint
CREATE TRIGGER "work_item_restriction_members_access_change" AFTER INSERT OR UPDATE OR DELETE ON "work_item_restriction_members"
FOR EACH STATEMENT EXECUTE FUNCTION "notify_access_change"();
--> statement-breakpoint

-- Built-in item types and priorities for the organization, as `ensureOrganization` makes them for a
-- new one (D1, C4). The values match `item-rules.ts`; a test checks they agree.
INSERT INTO "item_types" ("organization_id", "name", "icon", "level", "built_in")
SELECT o."id", t."name", t."icon", t."level", t."built_in"
FROM "organizations" o
CROSS JOIN (VALUES
  ('Epic', 'epic', 'standard', 'epic'),
  ('Story', 'story', 'standard', 'story'),
  ('Task', 'task', 'standard', 'task'),
  ('Bug', 'bug', 'standard', 'bug'),
  ('Subtask', 'subtask', 'subtask', 'subtask')
) AS t ("name", "icon", "level", "built_in");
--> statement-breakpoint
INSERT INTO "priorities" ("organization_id", "name", "rank")
SELECT o."id", p."name", p."rank"
FROM "organizations" o
CROSS JOIN (VALUES ('Highest', 1), ('High', 2), ('Medium', 3), ('Low', 4), ('Lowest', 5)) AS p ("name", "rank");
--> statement-breakpoint

-- Existing projects get their template's item types (1.3, Phase 4 C3, D2).
INSERT INTO "project_item_types" ("project_id", "item_type_id")
SELECT p."id", t."id"
FROM "projects" p
JOIN "item_types" t ON t."organization_id" = p."organization_id"
WHERE p."template" IN ('scrum', 'kanban')
   OR t."built_in" IN ('task', 'bug', 'subtask');
