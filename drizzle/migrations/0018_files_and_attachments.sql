CREATE TABLE "item_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid,
	"stored_object_id" uuid,
	"name" text NOT NULL,
	"uploaded_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by_user_id" uuid,
	CONSTRAINT "item_attachments_name_check" CHECK (length("item_attachments"."name") between 1 and 1000),
	CONSTRAINT "item_attachments_removed_check" CHECK (("item_attachments"."removed_at" is null) = ("item_attachments"."removed_by_user_id" is null)),
	CONSTRAINT "item_attachments_state_check" CHECK (("item_attachments"."removed_at" is null or "item_attachments"."item_id" is not null)
        and (("item_attachments"."stored_object_id" is null) = ("item_attachments"."removed_at" is not null)))
);
--> statement-breakpoint
CREATE TABLE "stored_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"size" bigint,
	"kind" text,
	"checksum" text,
	"width" integer,
	"height" integer,
	"scan" text DEFAULT 'none' NOT NULL,
	"uploaded_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stored_objects_key_unique" UNIQUE("key"),
	CONSTRAINT "stored_objects_complete_check" CHECK (num_nonnulls("stored_objects"."size", "stored_objects"."kind", "stored_objects"."checksum") in (0, 3)),
	CONSTRAINT "stored_objects_size_check" CHECK ("stored_objects"."size" >= 0),
	CONSTRAINT "stored_objects_scan_check" CHECK ("stored_objects"."scan" in ('none', 'clean'))
);
--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "max_upload_megabytes" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_stored_object_id_stored_objects_id_fk" FOREIGN KEY ("stored_object_id") REFERENCES "public"."stored_objects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_removed_by_user_id_users_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_objects" ADD CONSTRAINT "stored_objects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_objects" ADD CONSTRAINT "stored_objects_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_attachments_item_index" ON "item_attachments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "item_attachments_object_index" ON "item_attachments" USING btree ("stored_object_id");--> statement-breakpoint
CREATE INDEX "item_attachments_pending_index" ON "item_attachments" USING btree ("uploaded_by_user_id","created_at") WHERE "item_attachments"."item_id" is null;--> statement-breakpoint
CREATE INDEX "stored_objects_created_index" ON "stored_objects" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_max_upload_check" CHECK ("organizations"."max_upload_megabytes" between 1 and 500);--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'startDate', 'dueDate', 'estimate', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint', 'parent', 'link', 'custom-field', 'attachment'));