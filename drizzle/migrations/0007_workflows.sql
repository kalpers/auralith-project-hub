CREATE TABLE "resolutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rank" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_statuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"position" integer NOT NULL,
	"is_initial" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "workflow_statuses_name_check" CHECK (length(trim("workflow_statuses"."name")) > 0 and length("workflow_statuses"."name") <= 40),
	CONSTRAINT "workflow_statuses_category_check" CHECK ("workflow_statuses"."category" in ('todo', 'in_progress', 'done')),
	CONSTRAINT "workflow_statuses_position_check" CHECK ("workflow_statuses"."position" >= 0),
	CONSTRAINT "workflow_statuses_initial_check" CHECK (not ("workflow_statuses"."is_initial" and "workflow_statuses"."removed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "workflow_transitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"from_status_id" uuid,
	"to_status_id" uuid NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"permission" text,
	"required_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "workflow_transitions_name_check" CHECK (length("workflow_transitions"."name") <= 40),
	CONSTRAINT "workflow_transitions_self_check" CHECK ("workflow_transitions"."from_status_id" is distinct from "workflow_transitions"."to_status_id"),
	CONSTRAINT "workflow_transitions_permission_check" CHECK ("workflow_transitions"."permission" is null or "workflow_transitions"."permission" in ('items.create', 'items.edit', 'items.transition', 'items.assign', 'items.be-assigned', 'items.comment', 'items.attach', 'items.log-work', 'items.delete', 'sprints.manage', 'releases.manage', 'project.administer')),
	CONSTRAINT "workflow_transitions_fields_check" CHECK ("workflow_transitions"."required_fields" <@ array['assignee', 'dueDate', 'labels', 'description']::text[])
);
--> statement-breakpoint
CREATE TABLE "workflow_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"published_by_user_id" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_versions_version_check" CHECK ("workflow_versions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "workflows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"published_version" integer DEFAULT 1 NOT NULL,
	"draft" jsonb,
	"draft_updated_by_user_id" uuid,
	"draft_updated_at" timestamp with time zone,
	"move_job_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflows_published_version_check" CHECK ("workflows"."published_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "status_id" uuid;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "resolution_id" uuid;--> statement-breakpoint
ALTER TABLE "resolutions" ADD CONSTRAINT "resolutions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_statuses" ADD CONSTRAINT "workflow_statuses_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_statuses" ADD CONSTRAINT "workflow_statuses_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_transitions" ADD CONSTRAINT "workflow_transitions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_transitions" ADD CONSTRAINT "workflow_transitions_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_transitions" ADD CONSTRAINT "workflow_transitions_from_status_id_workflow_statuses_id_fk" FOREIGN KEY ("from_status_id") REFERENCES "public"."workflow_statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_transitions" ADD CONSTRAINT "workflow_transitions_to_status_id_workflow_statuses_id_fk" FOREIGN KEY ("to_status_id") REFERENCES "public"."workflow_statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_published_by_user_id_users_id_fk" FOREIGN KEY ("published_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_draft_updated_by_user_id_users_id_fk" FOREIGN KEY ("draft_updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_move_job_id_background_jobs_id_fk" FOREIGN KEY ("move_job_id") REFERENCES "public"."background_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "resolutions_rank_unique" ON "resolutions" USING btree ("organization_id","rank");--> statement-breakpoint
CREATE UNIQUE INDEX "resolutions_name_unique" ON "resolutions" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_statuses_name_unique" ON "workflow_statuses" USING btree ("workflow_id",lower("name")) WHERE "workflow_statuses"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_statuses_initial_unique" ON "workflow_statuses" USING btree ("workflow_id") WHERE "workflow_statuses"."is_initial" and "workflow_statuses"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "workflow_statuses_workflow_index" ON "workflow_statuses" USING btree ("workflow_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_transitions_pair_unique" ON "workflow_transitions" USING btree ("workflow_id","from_status_id","to_status_id") WHERE "workflow_transitions"."from_status_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_transitions_any_unique" ON "workflow_transitions" USING btree ("workflow_id","to_status_id") WHERE "workflow_transitions"."from_status_id" is null;--> statement-breakpoint
CREATE INDEX "workflow_transitions_workflow_index" ON "workflow_transitions" USING btree ("workflow_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_versions_unique" ON "workflow_versions" USING btree ("workflow_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "workflows_project_unique" ON "workflows" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_status_id_workflow_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."workflow_statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_resolution_id_resolutions_id_fk" FOREIGN KEY ("resolution_id") REFERENCES "public"."resolutions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_items_project_status_index" ON "work_items" USING btree ("project_id","status_id");--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'dueDate', 'created', 'restriction', 'status', 'status-moved', 'resolution'));