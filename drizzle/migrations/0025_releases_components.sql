CREATE TABLE "project_components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"default_assignee_user_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_components_name_check" CHECK (length(trim("project_components"."name")) > 0 and length("project_components"."name") <= 100),
	CONSTRAINT "project_components_description_check" CHECK (length("project_components"."description") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "project_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"start_date" date,
	"release_date" date,
	"state" text DEFAULT 'unreleased' NOT NULL,
	"released_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_versions_name_check" CHECK (length(trim("project_versions"."name")) > 0 and length("project_versions"."name") <= 100),
	CONSTRAINT "project_versions_description_check" CHECK (length("project_versions"."description") <= 1000),
	CONSTRAINT "project_versions_state_check" CHECK ("project_versions"."state" in ('unreleased', 'released', 'archived')),
	CONSTRAINT "project_versions_dates_check" CHECK ("project_versions"."start_date" is null or "project_versions"."release_date" is null or "project_versions"."start_date" <= "project_versions"."release_date"),
	CONSTRAINT "project_versions_released_check" CHECK (("project_versions"."state" = 'unreleased') = ("project_versions"."released_at" is null))
);
--> statement-breakpoint
CREATE TABLE "work_item_components" (
	"item_id" uuid NOT NULL,
	"component_id" uuid NOT NULL,
	CONSTRAINT "work_item_components_item_id_component_id_pk" PRIMARY KEY("item_id","component_id")
);
--> statement-breakpoint
CREATE TABLE "work_item_versions" (
	"item_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "work_item_versions_item_id_version_id_kind_pk" PRIMARY KEY("item_id","version_id","kind"),
	CONSTRAINT "work_item_versions_kind_check" CHECK ("work_item_versions"."kind" in ('fix', 'affects'))
);
--> statement-breakpoint
ALTER TABLE "bulk_edit_items" DROP CONSTRAINT "bulk_edit_items_reason_check";--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "project_components" ADD CONSTRAINT "project_components_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_components" ADD CONSTRAINT "project_components_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_components" ADD CONSTRAINT "project_components_default_assignee_user_id_users_id_fk" FOREIGN KEY ("default_assignee_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_components" ADD CONSTRAINT "work_item_components_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_components" ADD CONSTRAINT "work_item_components_component_id_project_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."project_components"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_versions" ADD CONSTRAINT "work_item_versions_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_versions" ADD CONSTRAINT "work_item_versions_version_id_project_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."project_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_components_name_unique" ON "project_components" USING btree ("project_id",lower("name")) WHERE "project_components"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "project_components_project_index" ON "project_components" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_versions_name_unique" ON "project_versions" USING btree ("project_id",lower("name")) WHERE "project_versions"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "project_versions_project_index" ON "project_versions" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "work_item_components_component_index" ON "work_item_components" USING btree ("component_id");--> statement-breakpoint
CREATE INDEX "work_item_versions_version_index" ON "work_item_versions" USING btree ("version_id","kind");--> statement-breakpoint
ALTER TABLE "bulk_edit_items" ADD CONSTRAINT "bulk_edit_items_reason_check" CHECK (("bulk_edit_items"."outcome" = 'skipped') = ("bulk_edit_items"."reason" is not null) and ("bulk_edit_items"."reason" is null or "bulk_edit_items"."reason" in ('no-access', 'not-allowed', 'no-transition', 'required-fields', 'invalid-value', 'sprint-full', 'subtask-versions')));--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'startDate', 'dueDate', 'estimate', 'components', 'fixVersions', 'affectsVersions', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint', 'parent', 'link', 'custom-field', 'attachment', 'time-remaining', 'original-estimate'));