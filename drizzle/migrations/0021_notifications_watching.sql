CREATE TABLE "item_due_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_due_reminders_unique" UNIQUE("item_id","due_date")
);
--> statement-breakpoint
CREATE TABLE "item_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_watches_unique" UNIQUE("user_id","item_id"),
	CONSTRAINT "item_watches_state_check" CHECK ("item_watches"."state" in ('watching', 'muted'))
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"auto_watch" boolean DEFAULT true NOT NULL,
	"email_assigned" boolean DEFAULT true NOT NULL,
	"email_mentioned" boolean DEFAULT true NOT NULL,
	"email_commented" boolean DEFAULT true NOT NULL,
	"email_status" boolean DEFAULT true NOT NULL,
	"email_fields" boolean DEFAULT false NOT NULL,
	"email_due" boolean DEFAULT true NOT NULL,
	"email_sprints" boolean DEFAULT true NOT NULL,
	"email_access_requests" boolean DEFAULT true NOT NULL,
	"email_restriction_removed" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_user_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid,
	"sprint_id" uuid,
	"actor_user_id" uuid,
	"comment_id" uuid,
	"access_request_id" uuid,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"due_date" date,
	"source_event_id" uuid,
	"read_at" timestamp with time zone,
	"email_due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_source_unique" UNIQUE("user_id","source_event_id"),
	CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'mentioned', 'commented', 'changed', 'due_soon', 'sprint_started', 'sprint_completed', 'access_requested', 'restriction_removed')),
	CONSTRAINT "notifications_target_check" CHECK (case when "notifications"."kind" in ('sprint_started', 'sprint_completed')
        then "notifications"."sprint_id" is not null and "notifications"."item_id" is null
        else "notifications"."item_id" is not null and "notifications"."sprint_id" is null end),
	CONSTRAINT "notifications_actor_check" CHECK (("notifications"."kind" = 'due_soon') = ("notifications"."actor_user_id" is null)),
	CONSTRAINT "notifications_comment_check" CHECK (case when "notifications"."kind" = 'commented' then "notifications"."comment_id" is not null
        when "notifications"."kind" = 'mentioned' then true else "notifications"."comment_id" is null end),
	CONSTRAINT "notifications_request_check" CHECK (("notifications"."kind" = 'access_requested') = ("notifications"."access_request_id" is not null)),
	CONSTRAINT "notifications_due_check" CHECK (("notifications"."kind" = 'due_soon') = ("notifications"."due_date" is not null)),
	CONSTRAINT "notifications_fields_check" CHECK (jsonb_typeof("notifications"."fields") = 'array' and ("notifications"."kind" = 'changed' or "notifications"."fields" = '[]'::jsonb))
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "time_zone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "item_due_reminders" ADD CONSTRAINT "item_due_reminders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_due_reminders" ADD CONSTRAINT "item_due_reminders_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_watches" ADD CONSTRAINT "item_watches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_watches" ADD CONSTRAINT "item_watches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_watches" ADD CONSTRAINT "item_watches_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_comment_id_item_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."item_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_access_request_id_item_access_requests_id_fk" FOREIGN KEY ("access_request_id") REFERENCES "public"."item_access_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_watches_item_index" ON "item_watches" USING btree ("item_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_due_unique" ON "notifications" USING btree ("user_id","item_id","due_date") WHERE "notifications"."kind" = 'due_soon';--> statement-breakpoint
CREATE INDEX "notifications_user_index" ON "notifications" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "notifications_unread_index" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "notifications_item_index" ON "notifications" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "notifications_comment_index" ON "notifications" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "notifications_request_index" ON "notifications" USING btree ("access_request_id");--> statement-breakpoint
CREATE INDEX "notifications_sprint_index" ON "notifications" USING btree ("sprint_id");--> statement-breakpoint
CREATE INDEX "notifications_updated_index" ON "notifications" USING btree ("updated_at");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_time_zone_check" CHECK (length("organizations"."time_zone") between 1 and 64);