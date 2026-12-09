CREATE TABLE "recent_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recent_views_unique" UNIQUE("user_id","kind","target_id"),
	CONSTRAINT "recent_views_kind_check" CHECK ("recent_views"."kind" in ('item', 'project'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "photo_object_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "photo_kind" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "photo_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recent_views" ADD CONSTRAINT "recent_views_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recent_views" ADD CONSTRAINT "recent_views_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recent_views_user_index" ON "recent_views" USING btree ("user_id","viewed_at");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_photo_object_id_stored_objects_id_fk" FOREIGN KEY ("photo_object_id") REFERENCES "public"."stored_objects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_title_check" CHECK ("users"."title" is null or char_length("users"."title") between 1 and 100);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_photo_check" CHECK (num_nonnulls("users"."photo_object_id", "users"."photo_kind", "users"."photo_changed_at") in (0, 3) and ("users"."photo_kind" is null or "users"."photo_kind" in ('image/png', 'image/jpeg', 'image/webp')));