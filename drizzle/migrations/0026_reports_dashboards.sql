CREATE TABLE "dashboard_gadgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"dashboard_id" uuid NOT NULL,
	"type" text NOT NULL,
	"column" integer NOT NULL,
	"position" integer NOT NULL,
	"settings" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dashboard_gadgets_type_check" CHECK ("dashboard_gadgets"."type" in ('filter-results', 'count-by-field', 'assigned-to-me', 'activity', 'sprint-burndown', 'created-vs-resolved', 'text-note')),
	CONSTRAINT "dashboard_gadgets_column_check" CHECK ("dashboard_gadgets"."column" between 0 and 2),
	CONSTRAINT "dashboard_gadgets_position_check" CHECK ("dashboard_gadgets"."position" >= 0),
	CONSTRAINT "dashboard_gadgets_settings_check" CHECK (jsonb_typeof("dashboard_gadgets"."settings") = 'object' and length("dashboard_gadgets"."settings"::text) <= 20000)
);
--> statement-breakpoint
CREATE TABLE "dashboard_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"dashboard_id" uuid NOT NULL,
	"group_id" uuid,
	"sbu_id" uuid,
	"project_id" uuid,
	CONSTRAINT "dashboard_shares_target_check" CHECK (num_nonnulls("dashboard_shares"."group_id", "dashboard_shares"."sbu_id", "dashboard_shares"."project_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "dashboards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"layout" integer DEFAULT 2 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dashboards_name_check" CHECK (length(trim("dashboards"."name")) > 0 and length("dashboards"."name") <= 100),
	CONSTRAINT "dashboards_description_check" CHECK (length("dashboards"."description") <= 500),
	CONSTRAINT "dashboards_layout_check" CHECK ("dashboards"."layout" between 1 and 3)
);
--> statement-breakpoint
ALTER TABLE "dashboard_gadgets" ADD CONSTRAINT "dashboard_gadgets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_gadgets" ADD CONSTRAINT "dashboard_gadgets_dashboard_id_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."dashboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_shares" ADD CONSTRAINT "dashboard_shares_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_shares" ADD CONSTRAINT "dashboard_shares_dashboard_id_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."dashboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_shares" ADD CONSTRAINT "dashboard_shares_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_shares" ADD CONSTRAINT "dashboard_shares_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_shares" ADD CONSTRAINT "dashboard_shares_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dashboard_gadgets_dashboard_index" ON "dashboard_gadgets" USING btree ("dashboard_id","column","position");--> statement-breakpoint
CREATE UNIQUE INDEX "dashboard_shares_group_unique" ON "dashboard_shares" USING btree ("dashboard_id","group_id") WHERE "dashboard_shares"."group_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "dashboard_shares_sbu_unique" ON "dashboard_shares" USING btree ("dashboard_id","sbu_id") WHERE "dashboard_shares"."sbu_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "dashboard_shares_project_unique" ON "dashboard_shares" USING btree ("dashboard_id","project_id") WHERE "dashboard_shares"."project_id" is not null;--> statement-breakpoint
CREATE INDEX "dashboard_shares_dashboard_index" ON "dashboard_shares" USING btree ("dashboard_id");--> statement-breakpoint
CREATE INDEX "dashboard_shares_group_index" ON "dashboard_shares" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "dashboard_shares_sbu_index" ON "dashboard_shares" USING btree ("sbu_id");--> statement-breakpoint
CREATE INDEX "dashboard_shares_project_index" ON "dashboard_shares" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dashboards_name_unique" ON "dashboards" USING btree ("owner_user_id",lower("name"));--> statement-breakpoint
CREATE INDEX "item_comments_project_index" ON "item_comments" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "work_item_history_project_index" ON "work_item_history" USING btree ("project_id","field","occurred_at");