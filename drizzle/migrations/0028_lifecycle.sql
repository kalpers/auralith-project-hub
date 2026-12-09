CREATE TABLE "project_key_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"old_key" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_key_history_key_check" CHECK ("project_key_history"."old_key" ~ '^[A-Z]{2,10}$')
);
--> statement-breakpoint
CREATE TABLE "item_key_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"old_project_key" text NOT NULL,
	"old_number" integer NOT NULL,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "archived_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "deleted_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "project_key_history" ADD CONSTRAINT "project_key_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_key_history" ADD CONSTRAINT "project_key_history_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_key_history" ADD CONSTRAINT "item_key_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_key_history" ADD CONSTRAINT "item_key_history_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_key_history_key_unique" ON "project_key_history" USING btree ("organization_id","old_key");--> statement-breakpoint
CREATE INDEX "project_key_history_project_index" ON "project_key_history" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "item_key_history_key_unique" ON "item_key_history" USING btree ("organization_id","old_project_key","old_number");--> statement-breakpoint
CREATE INDEX "item_key_history_item_index" ON "item_key_history" USING btree ("item_id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_archived_by_user_id_users_id_fk" FOREIGN KEY ("archived_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_items_trash_index" ON "work_items" USING btree ("project_id","deleted_at") WHERE "work_items"."deleted_at" is not null;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_archived_check" CHECK (("projects"."archived_at" is null) = ("projects"."archived_by_user_id" is null));--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'startDate', 'dueDate', 'estimate', 'components', 'fixVersions', 'affectsVersions', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint', 'parent', 'link', 'custom-field', 'attachment', 'time-remaining', 'original-estimate', 'moved', 'trashed'));--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_deleted_check" CHECK (("work_items"."deleted_at" is null) = ("work_items"."deleted_by_user_id" is null));