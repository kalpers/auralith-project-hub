CREATE TABLE "group_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_memberships_unique" UNIQUE("group_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sbu_id" uuid,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "groups_name_check" CHECK (length(trim("groups"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "project_role_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"role" text NOT NULL,
	"user_id" uuid,
	"group_id" uuid,
	"sbu_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_role_grants_role_check" CHECK ("project_role_grants"."role" in ('viewer', 'member', 'administrator')),
	CONSTRAINT "project_role_grants_principal_check" CHECK (num_nonnulls("project_role_grants"."user_id", "project_role_grants"."group_id", "project_role_grants"."sbu_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "project_role_permissions" (
	"project_id" uuid NOT NULL,
	"role" text NOT NULL,
	"permission" text NOT NULL,
	CONSTRAINT "project_role_permissions_project_id_role_permission_pk" PRIMARY KEY("project_id","role","permission"),
	CONSTRAINT "project_role_permissions_check" CHECK (("project_role_permissions"."role" = 'viewer' and "project_role_permissions"."permission" in ('items.comment')) or ("project_role_permissions"."role" = 'member' and "project_role_permissions"."permission" in ('items.create', 'items.edit', 'items.transition', 'items.assign', 'items.be-assigned', 'items.comment', 'items.attach', 'items.log-work', 'items.delete', 'sprints.manage', 'releases.manage')))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sbu_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"lead_user_id" uuid NOT NULL,
	"color" text NOT NULL,
	"template" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_key_check" CHECK ("projects"."key" ~ '^[A-Z]{2,10}$'),
	CONSTRAINT "projects_name_check" CHECK (length(trim("projects"."name")) > 0 and length("projects"."name") <= 80),
	CONSTRAINT "projects_description_check" CHECK (length("projects"."description") <= 2000),
	CONSTRAINT "projects_color_check" CHECK ("projects"."color" in ('teal', 'green', 'olive', 'ochre', 'rust', 'rose', 'plum', 'slate')),
	CONSTRAINT "projects_template_check" CHECK ("projects"."template" in ('scrum', 'kanban', 'basic'))
);
--> statement-breakpoint
CREATE TABLE "sbu_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sbu_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sbu_memberships_unique" UNIQUE("sbu_id","user_id"),
	CONSTRAINT "sbu_memberships_role_check" CHECK ("sbu_memberships"."role" in ('member', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "sbus" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sbus_name_check" CHECK (length(trim("sbus"."name")) > 0)
);
--> statement-breakpoint
ALTER TABLE "account_notices" DROP CONSTRAINT "account_notices_kind_check";--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "sbu_id" uuid;--> statement-breakpoint
ALTER TABLE "group_memberships" ADD CONSTRAINT "group_memberships_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_memberships" ADD CONSTRAINT "group_memberships_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_memberships" ADD CONSTRAINT "group_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_role_grants" ADD CONSTRAINT "project_role_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_role_grants" ADD CONSTRAINT "project_role_grants_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_role_grants" ADD CONSTRAINT "project_role_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_role_grants" ADD CONSTRAINT "project_role_grants_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_role_grants" ADD CONSTRAINT "project_role_grants_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_role_permissions" ADD CONSTRAINT "project_role_permissions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_lead_user_id_users_id_fk" FOREIGN KEY ("lead_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sbu_memberships" ADD CONSTRAINT "sbu_memberships_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sbu_memberships" ADD CONSTRAINT "sbu_memberships_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sbu_memberships" ADD CONSTRAINT "sbu_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sbus" ADD CONSTRAINT "sbus_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_memberships_user_index" ON "group_memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "groups_organization_name_unique" ON "groups" USING btree ("organization_id",lower("name")) WHERE "groups"."sbu_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "groups_sbu_name_unique" ON "groups" USING btree ("sbu_id",lower("name")) WHERE "groups"."sbu_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "project_role_grants_user_unique" ON "project_role_grants" USING btree ("project_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_role_grants_group_unique" ON "project_role_grants" USING btree ("project_id","group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_role_grants_sbu_unique" ON "project_role_grants" USING btree ("project_id","sbu_id");--> statement-breakpoint
CREATE INDEX "project_role_grants_user_index" ON "project_role_grants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "project_role_grants_group_index" ON "project_role_grants" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "project_role_grants_sbu_index" ON "project_role_grants" USING btree ("sbu_id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_key_unique" ON "projects" USING btree ("organization_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_sbu_name_unique" ON "projects" USING btree ("sbu_id",lower("name"));--> statement-breakpoint
CREATE INDEX "sbu_memberships_user_index" ON "sbu_memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sbus_name_unique" ON "sbus" USING btree ("organization_id",lower("name"));--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_sbu_id_sbus_id_fk" FOREIGN KEY ("sbu_id") REFERENCES "public"."sbus"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_sbu_time_index" ON "audit_events" USING btree ("sbu_id","occurred_at");--> statement-breakpoint
ALTER TABLE "account_notices" ADD CONSTRAINT "account_notices_kind_check" CHECK ("account_notices"."kind" in ('reset_link_created', 'two_step_removed', 'email_changed', 'password_reset', 'admin_self_granted'));