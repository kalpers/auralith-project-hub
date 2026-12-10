ALTER TABLE "link_types" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "link_types" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "priorities" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "priorities" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "priorities" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "resolutions" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "resolutions" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "resolutions" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_events_actor_time_index" ON "audit_events" USING btree ("organization_id","actor_user_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_event_time_index" ON "audit_events" USING btree ("organization_id","event","occurred_at");--> statement-breakpoint
-- Existing organizations keep today's defaults: Medium, and the first resolution (Phase 20).
UPDATE "priorities" SET "is_default" = true WHERE lower("name") = 'medium';--> statement-breakpoint
UPDATE "priorities" p SET "is_default" = true WHERE NOT EXISTS (SELECT 1 FROM "priorities" d WHERE d."organization_id" = p."organization_id" AND d."is_default") AND p."rank" = (SELECT min(m."rank") FROM "priorities" m WHERE m."organization_id" = p."organization_id");--> statement-breakpoint
UPDATE "resolutions" SET "is_default" = true WHERE "rank" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX "priorities_default_unique" ON "priorities" USING btree ("organization_id") WHERE "priorities"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "resolutions_default_unique" ON "resolutions" USING btree ("organization_id") WHERE "resolutions"."is_default";