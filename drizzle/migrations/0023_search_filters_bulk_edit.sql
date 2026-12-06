CREATE TABLE "bulk_edit_items" (
	"job_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	CONSTRAINT "bulk_edit_items_job_id_item_id_pk" PRIMARY KEY("job_id","item_id"),
	CONSTRAINT "bulk_edit_items_outcome_check" CHECK ("bulk_edit_items"."outcome" in ('pending', 'changed', 'skipped')),
	CONSTRAINT "bulk_edit_items_reason_check" CHECK (("bulk_edit_items"."outcome" = 'skipped') = ("bulk_edit_items"."reason" is not null) and ("bulk_edit_items"."reason" is null or "bulk_edit_items"."reason" in ('no-access', 'not-allowed', 'no-transition', 'required-fields', 'invalid-value', 'sprint-full')))
);
--> statement-breakpoint
CREATE TABLE "project_quick_filters" (
	"project_id" uuid NOT NULL,
	"filter_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "project_quick_filters_project_id_filter_id_pk" PRIMARY KEY("project_id","filter_id"),
	CONSTRAINT "project_quick_filters_position_check" CHECK ("project_quick_filters"."position" between 0 and 5)
);
--> statement-breakpoint
CREATE TABLE "saved_filter_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"filter_id" uuid NOT NULL,
	"group_id" uuid,
	"sbu_id" uuid,
	"project_id" uuid,
	CONSTRAINT "saved_filter_shares_target_check" CHECK (num_nonnulls("saved_filter_shares"."group_id", "saved_filter_shares"."sbu_id", "saved_filter_shares"."project_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "saved_filters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"query" text NOT NULL,
	"columns" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_filters_name_check" CHECK (length(trim("saved_filters"."name")) > 0 and length("saved_filters"."name") <= 100),
	CONSTRAINT "saved_filters_query_check" CHECK (length("saved_filters"."query") <= 2000),
	CONSTRAINT "saved_filters_columns_check" CHECK (jsonb_typeof("saved_filters"."columns") = 'array' and jsonb_array_length("saved_filters"."columns") <= 20)
);
--> statement-breakpoint
CREATE TABLE "item_search_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"comment_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"labels" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"vector" "tsvector" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_target_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_fields_check";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "bulk_job_id" uuid;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "search_language" text DEFAULT 'english' NOT NULL;--> statement-breakpoint
ALTER TABLE "bulk_edit_items" ADD CONSTRAINT "bulk_edit_items_job_id_background_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."background_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_edit_items" ADD CONSTRAINT "bulk_edit_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_edit_items" ADD CONSTRAINT "bulk_edit_items_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_quick_filters" ADD CONSTRAINT "project_quick_filters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_quick_filters" ADD CONSTRAINT "project_quick_filters_filter_id_saved_filters_id_fk" FOREIGN KEY ("filter_id") REFERENCES "public"."saved_filters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_shares" ADD CONSTRAINT "saved_filter_shares_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_shares" ADD CONSTRAINT "saved_filter_shares_filter_id_saved_filters_id_fk" FOREIGN KEY ("filter_id") REFERENCES "public"."saved_filters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_shares" ADD CONSTRAINT "saved_filter_shares_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_shares" ADD CONSTRAINT "saved_filter_shares_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filter_shares" ADD CONSTRAINT "saved_filter_shares_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filters" ADD CONSTRAINT "saved_filters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_filters" ADD CONSTRAINT "saved_filters_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_search_entries" ADD CONSTRAINT "item_search_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_search_entries" ADD CONSTRAINT "item_search_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_search_entries" ADD CONSTRAINT "item_search_entries_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_search_entries" ADD CONSTRAINT "item_search_entries_comment_id_item_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."item_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_edit_items_item_index" ON "bulk_edit_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "bulk_edit_items_pending_index" ON "bulk_edit_items" USING btree ("job_id","position") WHERE "bulk_edit_items"."outcome" = 'pending';--> statement-breakpoint
CREATE INDEX "project_quick_filters_filter_index" ON "project_quick_filters" USING btree ("filter_id");--> statement-breakpoint
CREATE UNIQUE INDEX "saved_filter_shares_group_unique" ON "saved_filter_shares" USING btree ("filter_id","group_id") WHERE "saved_filter_shares"."group_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_filter_shares_sbu_unique" ON "saved_filter_shares" USING btree ("filter_id","sbu_id") WHERE "saved_filter_shares"."sbu_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_filter_shares_project_unique" ON "saved_filter_shares" USING btree ("filter_id","project_id") WHERE "saved_filter_shares"."project_id" is not null;--> statement-breakpoint
CREATE INDEX "saved_filter_shares_filter_index" ON "saved_filter_shares" USING btree ("filter_id");--> statement-breakpoint
CREATE INDEX "saved_filter_shares_group_index" ON "saved_filter_shares" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "saved_filter_shares_sbu_index" ON "saved_filter_shares" USING btree ("sbu_id");--> statement-breakpoint
CREATE INDEX "saved_filter_shares_project_index" ON "saved_filter_shares" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "saved_filters_name_unique" ON "saved_filters" USING btree ("owner_user_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "item_search_entries_item_unique" ON "item_search_entries" USING btree ("item_id") WHERE "item_search_entries"."comment_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "item_search_entries_comment_unique" ON "item_search_entries" USING btree ("comment_id") WHERE "item_search_entries"."comment_id" is not null;--> statement-breakpoint
CREATE INDEX "item_search_entries_item_index" ON "item_search_entries" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "item_search_entries_vector_index" ON "item_search_entries" USING gin ("vector");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_bulk_job_id_background_jobs_id_fk" FOREIGN KEY ("bulk_job_id") REFERENCES "public"."background_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_bulk_index" ON "notifications" USING btree ("bulk_job_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'mentioned', 'commented', 'changed', 'due_soon', 'sprint_started', 'sprint_completed', 'access_requested', 'restriction_removed', 'bulk_changed'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_target_check" CHECK (case when "notifications"."kind" in ('sprint_started', 'sprint_completed')
        then "notifications"."sprint_id" is not null and "notifications"."item_id" is null and "notifications"."bulk_job_id" is null
        when "notifications"."kind" = 'bulk_changed'
        then "notifications"."bulk_job_id" is not null and "notifications"."item_id" is null and "notifications"."sprint_id" is null
        else "notifications"."item_id" is not null and "notifications"."sprint_id" is null and "notifications"."bulk_job_id" is null end);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_fields_check" CHECK (jsonb_typeof("notifications"."fields") = 'array' and ("notifications"."kind" in ('changed', 'bulk_changed') or "notifications"."fields" = '[]'::jsonb));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_search_language_check" CHECK ("organizations"."search_language" in ('english', 'simple'));