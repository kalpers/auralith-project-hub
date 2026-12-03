CREATE TABLE "sprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'planned' NOT NULL,
	"start_date" date,
	"end_date" date,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"position" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sprints_state_check" CHECK ("sprints"."state" in ('planned', 'active', 'completed')),
	CONSTRAINT "sprints_name_check" CHECK (length(trim("sprints"."name")) > 0 and length("sprints"."name") <= 80),
	CONSTRAINT "sprints_goal_check" CHECK (length("sprints"."goal") <= 500),
	CONSTRAINT "sprints_dates_check" CHECK (("sprints"."start_date" is null) = ("sprints"."end_date" is null) and ("sprints"."start_date" is null or "sprints"."end_date" between "sprints"."start_date" and "sprints"."start_date" + 365)),
	CONSTRAINT "sprints_lifecycle_check" CHECK (("sprints"."state" = 'planned' and "sprints"."started_at" is null and "sprints"."completed_at" is null)
        or ("sprints"."state" = 'active' and "sprints"."started_at" is not null and "sprints"."completed_at" is null and "sprints"."start_date" is not null)
        or ("sprints"."state" = 'completed' and "sprints"."started_at" is not null and "sprints"."completed_at" is not null and "sprints"."start_date" is not null)),
	CONSTRAINT "sprints_deleted_check" CHECK ("sprints"."deleted_at" is null or "sprints"."state" = 'planned')
);
--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "boards" ADD COLUMN "backlog_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "estimate_unit" text DEFAULT 'points' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "estimate" numeric(6, 2);--> statement-breakpoint
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sprints_one_active_unique" ON "sprints" USING btree ("project_id") WHERE "sprints"."state" = 'active';--> statement-breakpoint
CREATE INDEX "sprints_project_index" ON "sprints" USING btree ("project_id","state","position");--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_items_sprint_index" ON "work_items" USING btree ("sprint_id");--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_backlog_check" CHECK (not "boards"."backlog_enabled" or "boards"."kind" = 'kanban');--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_estimate_unit_check" CHECK ("projects"."estimate_unit" in ('points', 'hours'));--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'dueDate', 'estimate', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint'));--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_estimate_check" CHECK ("work_items"."estimate" is null or "work_items"."estimate" between 0 and 9999.99);