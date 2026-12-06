CREATE TABLE "comment_reactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_reactions_emoji_check" CHECK (length("comment_reactions"."emoji") between 1 and 32)
);
--> statement-breakpoint
CREATE TABLE "item_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"thread_id" uuid,
	"author_user_id" uuid NOT NULL,
	"body" jsonb,
	"body_schema" integer,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"deleted_by_user_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_comments_thread_check" CHECK ("item_comments"."thread_id" <> "item_comments"."id"),
	CONSTRAINT "item_comments_deleted_check" CHECK (("item_comments"."deleted_at" is null) = ("item_comments"."deleted_by_user_id" is null)
        and ("item_comments"."deleted_at" is null) = ("item_comments"."body" is not null)
        and ("item_comments"."body" is null) = ("item_comments"."body_schema" is null))
);
--> statement-breakpoint
CREATE TABLE "item_work_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"replaces_log_id" uuid,
	"user_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"work_date" date,
	"minutes" integer,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_work_logs_kind_check" CHECK ("item_work_logs"."kind" in ('log', 'correction', 'removal')),
	CONSTRAINT "item_work_logs_shape_check" CHECK (("item_work_logs"."kind" = 'log') = ("item_work_logs"."replaces_log_id" is null)
        and ("item_work_logs"."kind" = 'removal') = ("item_work_logs"."minutes" is null)
        and ("item_work_logs"."minutes" is null) = ("item_work_logs"."work_date" is null)
        and ("item_work_logs"."kind" <> 'removal' or "item_work_logs"."note" = '')),
	CONSTRAINT "item_work_logs_minutes_check" CHECK ("item_work_logs"."minutes" is null or "item_work_logs"."minutes" between 1 and 59940),
	CONSTRAINT "item_work_logs_note_check" CHECK (length("item_work_logs"."note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "remaining_minutes" integer;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "original_estimate_minutes" integer;--> statement-breakpoint
ALTER TABLE "comment_reactions" ADD CONSTRAINT "comment_reactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_reactions" ADD CONSTRAINT "comment_reactions_comment_id_item_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."item_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_reactions" ADD CONSTRAINT "comment_reactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_comments" ADD CONSTRAINT "item_comments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_comments" ADD CONSTRAINT "item_comments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_comments" ADD CONSTRAINT "item_comments_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_comments" ADD CONSTRAINT "item_comments_thread_id_item_comments_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."item_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_comments" ADD CONSTRAINT "item_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_comments" ADD CONSTRAINT "item_comments_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_work_logs" ADD CONSTRAINT "item_work_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_work_logs" ADD CONSTRAINT "item_work_logs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_work_logs" ADD CONSTRAINT "item_work_logs_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_work_logs" ADD CONSTRAINT "item_work_logs_replaces_log_id_item_work_logs_id_fk" FOREIGN KEY ("replaces_log_id") REFERENCES "public"."item_work_logs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_work_logs" ADD CONSTRAINT "item_work_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_work_logs" ADD CONSTRAINT "item_work_logs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comment_reactions_unique" ON "comment_reactions" USING btree ("comment_id","user_id","emoji");--> statement-breakpoint
CREATE INDEX "comment_reactions_user_index" ON "comment_reactions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "item_comments_item_index" ON "item_comments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "item_comments_thread_index" ON "item_comments" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "item_comments_author_index" ON "item_comments" USING btree ("author_user_id");--> statement-breakpoint
CREATE INDEX "item_work_logs_item_index" ON "item_work_logs" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "item_work_logs_user_index" ON "item_work_logs" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "item_work_logs_replaces_unique" ON "item_work_logs" USING btree ("replaces_log_id");--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'startDate', 'dueDate', 'estimate', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint', 'parent', 'link', 'custom-field', 'attachment', 'time-remaining', 'original-estimate'));--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_time_check" CHECK (("work_items"."remaining_minutes" is null or "work_items"."remaining_minutes" between 0 and 59940)
        and ("work_items"."original_estimate_minutes" is null or "work_items"."original_estimate_minutes" between 0 and 59940));