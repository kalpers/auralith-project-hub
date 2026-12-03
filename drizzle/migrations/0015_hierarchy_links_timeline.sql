CREATE TABLE "link_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"built_in" text,
	"name" text NOT NULL,
	"outward" text NOT NULL,
	"inward" text NOT NULL,
	"symmetric" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_types_built_in_check" CHECK ("link_types"."built_in" in ('blocks', 'relates', 'duplicates', 'clones')),
	CONSTRAINT "link_types_text_check" CHECK (length(trim("link_types"."name")) > 0 and length("link_types"."name") <= 40
        and length(trim("link_types"."outward")) > 0 and length("link_types"."outward") <= 40
        and length(trim("link_types"."inward")) > 0 and length("link_types"."inward") <= 40)
);
--> statement-breakpoint
CREATE TABLE "work_item_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"link_type_id" uuid NOT NULL,
	"source_item_id" uuid NOT NULL,
	"target_item_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_item_links_self_check" CHECK ("work_item_links"."source_item_id" <> "work_item_links"."target_item_id")
);
--> statement-breakpoint
ALTER TABLE "item_types" DROP CONSTRAINT "item_types_level_check";--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "link_types" ADD CONSTRAINT "link_types_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_links" ADD CONSTRAINT "work_item_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_links" ADD CONSTRAINT "work_item_links_link_type_id_link_types_id_fk" FOREIGN KEY ("link_type_id") REFERENCES "public"."link_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_links" ADD CONSTRAINT "work_item_links_source_item_id_work_items_id_fk" FOREIGN KEY ("source_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_links" ADD CONSTRAINT "work_item_links_target_item_id_work_items_id_fk" FOREIGN KEY ("target_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_links" ADD CONSTRAINT "work_item_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "link_types_name_unique" ON "link_types" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "link_types_built_in_unique" ON "link_types" USING btree ("organization_id","built_in");--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_links_unique" ON "work_item_links" USING btree ("link_type_id","source_item_id","target_item_id");--> statement-breakpoint
CREATE INDEX "work_item_links_source_index" ON "work_item_links" USING btree ("source_item_id");--> statement-breakpoint
CREATE INDEX "work_item_links_target_index" ON "work_item_links" USING btree ("target_item_id");--> statement-breakpoint
ALTER TABLE "item_types" ADD CONSTRAINT "item_types_level_check" CHECK ("item_types"."level" in ('epic', 'standard', 'subtask'));--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'startDate', 'dueDate', 'estimate', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint', 'parent', 'link'));--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_dates_check" CHECK ("work_items"."start_date" is null or "work_items"."due_date" is null or "work_items"."start_date" <= "work_items"."due_date");