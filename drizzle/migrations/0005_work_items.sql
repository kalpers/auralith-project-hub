CREATE TABLE "item_access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by_user_id" uuid,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "item_access_requests_state_check" CHECK ("item_access_requests"."state" in ('open', 'dismissed', 'granted')),
	CONSTRAINT "item_access_requests_note_check" CHECK (length("item_access_requests"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "item_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"icon" text NOT NULL,
	"level" text NOT NULL,
	"built_in" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_types_name_check" CHECK (length(trim("item_types"."name")) > 0 and length("item_types"."name") <= 40),
	CONSTRAINT "item_types_icon_check" CHECK ("item_types"."icon" in ('epic', 'story', 'task', 'bug', 'subtask', 'idea', 'risk', 'chore')),
	CONSTRAINT "item_types_level_check" CHECK ("item_types"."level" in ('standard', 'subtask')),
	CONSTRAINT "item_types_built_in_check" CHECK ("item_types"."built_in" in ('epic', 'story', 'task', 'bug', 'subtask'))
);
--> statement-breakpoint
CREATE TABLE "priorities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rank" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_item_types" (
	"project_id" uuid NOT NULL,
	"item_type_id" uuid NOT NULL,
	CONSTRAINT "project_item_types_project_id_item_type_id_pk" PRIMARY KEY("project_id","item_type_id")
);
--> statement-breakpoint
CREATE TABLE "work_item_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"change_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"field" text NOT NULL,
	"from_value" jsonb,
	"to_value" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'dueDate', 'created', 'restriction'))
);
--> statement-breakpoint
CREATE TABLE "work_item_labels" (
	"item_id" uuid NOT NULL,
	"label" text NOT NULL,
	CONSTRAINT "work_item_labels_label_check" CHECK (length("work_item_labels"."label") between 1 and 50 and "work_item_labels"."label" !~ '[[:space:],]')
);
--> statement-breakpoint
CREATE TABLE "work_item_restriction_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"user_id" uuid,
	"group_id" uuid,
	CONSTRAINT "work_item_restriction_members_check" CHECK (num_nonnulls("work_item_restriction_members"."user_id", "work_item_restriction_members"."group_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "work_item_restrictions" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"set_by_user_id" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"item_type_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"description" jsonb,
	"description_schema" integer,
	"priority_id" uuid NOT NULL,
	"assignee_user_id" uuid,
	"reporter_user_id" uuid NOT NULL,
	"parent_id" uuid,
	"due_date" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_items_number_check" CHECK ("work_items"."number" > 0),
	CONSTRAINT "work_items_summary_check" CHECK (length(trim("work_items"."summary")) > 0 and length("work_items"."summary") <= 255),
	CONSTRAINT "work_items_description_check" CHECK (("work_items"."description" is null) = ("work_items"."description_schema" is null)),
	CONSTRAINT "work_items_parent_check" CHECK ("work_items"."parent_id" <> "work_items"."id")
);
--> statement-breakpoint
ALTER TABLE "account_notices" DROP CONSTRAINT "account_notices_kind_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "item_counter" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "item_access_requests" ADD CONSTRAINT "item_access_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_access_requests" ADD CONSTRAINT "item_access_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_access_requests" ADD CONSTRAINT "item_access_requests_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_access_requests" ADD CONSTRAINT "item_access_requests_requester_user_id_users_id_fk" FOREIGN KEY ("requester_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_access_requests" ADD CONSTRAINT "item_access_requests_resolved_by_user_id_users_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_types" ADD CONSTRAINT "item_types_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "priorities" ADD CONSTRAINT "priorities_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_item_types" ADD CONSTRAINT "project_item_types_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_item_types" ADD CONSTRAINT "project_item_types_item_type_id_item_types_id_fk" FOREIGN KEY ("item_type_id") REFERENCES "public"."item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_labels" ADD CONSTRAINT "work_item_labels_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restriction_members" ADD CONSTRAINT "work_item_restriction_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restriction_members" ADD CONSTRAINT "work_item_restriction_members_item_id_work_item_restrictions_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_item_restrictions"("item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restriction_members" ADD CONSTRAINT "work_item_restriction_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restriction_members" ADD CONSTRAINT "work_item_restriction_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restrictions" ADD CONSTRAINT "work_item_restrictions_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restrictions" ADD CONSTRAINT "work_item_restrictions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_restrictions" ADD CONSTRAINT "work_item_restrictions_set_by_user_id_users_id_fk" FOREIGN KEY ("set_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_item_type_id_item_types_id_fk" FOREIGN KEY ("item_type_id") REFERENCES "public"."item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_priority_id_priorities_id_fk" FOREIGN KEY ("priority_id") REFERENCES "public"."priorities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_reporter_user_id_users_id_fk" FOREIGN KEY ("reporter_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_parent_id_work_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_access_requests_open_unique" ON "item_access_requests" USING btree ("item_id","requester_user_id") WHERE "item_access_requests"."state" = 'open';--> statement-breakpoint
CREATE INDEX "item_access_requests_project_index" ON "item_access_requests" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "item_access_requests_requester_index" ON "item_access_requests" USING btree ("requester_user_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "item_types_name_unique" ON "item_types" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "item_types_built_in_unique" ON "item_types" USING btree ("organization_id","built_in");--> statement-breakpoint
CREATE UNIQUE INDEX "priorities_rank_unique" ON "priorities" USING btree ("organization_id","rank");--> statement-breakpoint
CREATE UNIQUE INDEX "priorities_name_unique" ON "priorities" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE INDEX "project_item_types_type_index" ON "project_item_types" USING btree ("item_type_id");--> statement-breakpoint
CREATE INDEX "work_item_history_item_index" ON "work_item_history" USING btree ("item_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_labels_unique" ON "work_item_labels" USING btree ("item_id",lower("label"));--> statement-breakpoint
CREATE INDEX "work_item_labels_label_index" ON "work_item_labels" USING btree (lower("label"));--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_restriction_members_user_unique" ON "work_item_restriction_members" USING btree ("item_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_restriction_members_group_unique" ON "work_item_restriction_members" USING btree ("item_id","group_id");--> statement-breakpoint
CREATE INDEX "work_item_restriction_members_user_index" ON "work_item_restriction_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "work_item_restriction_members_group_index" ON "work_item_restriction_members" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_items_number_unique" ON "work_items" USING btree ("project_id","number");--> statement-breakpoint
CREATE INDEX "work_items_project_updated_index" ON "work_items" USING btree ("project_id","updated_at");--> statement-breakpoint
CREATE INDEX "work_items_parent_index" ON "work_items" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "work_items_assignee_index" ON "work_items" USING btree ("assignee_user_id");--> statement-breakpoint
CREATE INDEX "work_items_reporter_index" ON "work_items" USING btree ("reporter_user_id");--> statement-breakpoint
ALTER TABLE "account_notices" ADD CONSTRAINT "account_notices_kind_check" CHECK ("account_notices"."kind" in ('reset_link_created', 'two_step_removed', 'email_changed', 'password_reset', 'admin_self_granted', 'item_restriction_removed', 'item_access_requested'));