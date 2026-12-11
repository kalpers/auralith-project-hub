CREATE TABLE "code_host_branch_items" (
	"organization_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	CONSTRAINT "code_host_branch_items_branch_id_item_id_pk" PRIMARY KEY("branch_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "code_host_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"name" text NOT NULL,
	"head_sha" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_host_branches_name_check" CHECK (length("code_host_branches"."name") between 1 and 255),
	CONSTRAINT "code_host_branches_sha_check" CHECK ("code_host_branches"."head_sha" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
CREATE TABLE "code_host_commit_items" (
	"organization_id" uuid NOT NULL,
	"commit_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	CONSTRAINT "code_host_commit_items_commit_id_item_id_pk" PRIMARY KEY("commit_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "code_host_commits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"message" text NOT NULL,
	"author_name" text NOT NULL,
	"author_login" text,
	"committed_at" timestamp with time zone NOT NULL,
	"html_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_host_commits_sha_check" CHECK ("code_host_commits"."sha" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "code_host_commits_message_check" CHECK (length("code_host_commits"."message") <= 1000),
	CONSTRAINT "code_host_commits_author_check" CHECK (length("code_host_commits"."author_name") <= 200),
	CONSTRAINT "code_host_commits_login_check" CHECK (length("code_host_commits"."author_login") <= 100),
	CONSTRAINT "code_host_commits_url_check" CHECK (length("code_host_commits"."html_url") <= 500)
);
--> statement-breakpoint
CREATE TABLE "code_host_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"github_repository_id" bigint,
	"data" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "code_host_deliveries_status_check" CHECK ("code_host_deliveries"."status" in ('pending', 'processed', 'ignored', 'failed')),
	CONSTRAINT "code_host_deliveries_delivery_check" CHECK (length("code_host_deliveries"."delivery_id") between 1 and 100),
	CONSTRAINT "code_host_deliveries_event_check" CHECK (length("code_host_deliveries"."event") between 1 and 60),
	CONSTRAINT "code_host_deliveries_error_check" CHECK (length("code_host_deliveries"."error_code") <= 60)
);
--> statement-breakpoint
CREATE TABLE "code_host_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"github_installation_id" bigint NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text NOT NULL,
	"suspended" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_host_installations_login_check" CHECK (length("code_host_installations"."account_login") <= 100),
	CONSTRAINT "code_host_installations_type_check" CHECK (length("code_host_installations"."account_type") <= 40)
);
--> statement-breakpoint
CREATE TABLE "code_host_pull_request_items" (
	"organization_id" uuid NOT NULL,
	"pull_request_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	CONSTRAINT "code_host_pull_request_items_pull_request_id_item_id_pk" PRIMARY KEY("pull_request_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "code_host_pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"head_branch" text NOT NULL,
	"base_branch" text NOT NULL,
	"author_login" text,
	"html_url" text,
	"github_updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "code_host_pull_requests_state_check" CHECK ("code_host_pull_requests"."state" in ('open', 'draft', 'merged', 'closed')),
	CONSTRAINT "code_host_pull_requests_title_check" CHECK (length("code_host_pull_requests"."title") <= 300),
	CONSTRAINT "code_host_pull_requests_branches_check" CHECK (length("code_host_pull_requests"."head_branch") <= 255 and length("code_host_pull_requests"."base_branch") <= 255),
	CONSTRAINT "code_host_pull_requests_login_check" CHECK (length("code_host_pull_requests"."author_login") <= 100),
	CONSTRAINT "code_host_pull_requests_url_check" CHECK (length("code_host_pull_requests"."html_url") <= 500)
);
--> statement-breakpoint
CREATE TABLE "code_host_repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"github_repository_id" bigint NOT NULL,
	"full_name" text NOT NULL,
	"default_branch" text,
	"html_url" text,
	"private" boolean DEFAULT true NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp with time zone,
	"sync_requested_at" timestamp with time zone,
	"last_delivery_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_host_repositories_name_check" CHECK (length("code_host_repositories"."full_name") between 1 and 200),
	CONSTRAINT "code_host_repositories_branch_check" CHECK (length("code_host_repositories"."default_branch") <= 255),
	CONSTRAINT "code_host_repositories_url_check" CHECK (length("code_host_repositories"."html_url") <= 500)
);
--> statement-breakpoint
CREATE TABLE "code_host_repository_projects" (
	"organization_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"connected_by_user_id" uuid NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_host_repository_projects_repository_id_project_id_pk" PRIMARY KEY("repository_id","project_id")
);
--> statement-breakpoint
ALTER TABLE "code_host_branch_items" ADD CONSTRAINT "code_host_branch_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_branch_items" ADD CONSTRAINT "code_host_branch_items_branch_id_code_host_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."code_host_branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_branch_items" ADD CONSTRAINT "code_host_branch_items_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_branches" ADD CONSTRAINT "code_host_branches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_branches" ADD CONSTRAINT "code_host_branches_repository_id_code_host_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_host_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_commit_items" ADD CONSTRAINT "code_host_commit_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_commit_items" ADD CONSTRAINT "code_host_commit_items_commit_id_code_host_commits_id_fk" FOREIGN KEY ("commit_id") REFERENCES "public"."code_host_commits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_commit_items" ADD CONSTRAINT "code_host_commit_items_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_commits" ADD CONSTRAINT "code_host_commits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_commits" ADD CONSTRAINT "code_host_commits_repository_id_code_host_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_host_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_deliveries" ADD CONSTRAINT "code_host_deliveries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_installations" ADD CONSTRAINT "code_host_installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_pull_request_items" ADD CONSTRAINT "code_host_pull_request_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_pull_request_items" ADD CONSTRAINT "code_host_pull_request_items_pull_request_id_code_host_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."code_host_pull_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_pull_request_items" ADD CONSTRAINT "code_host_pull_request_items_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_pull_requests" ADD CONSTRAINT "code_host_pull_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_pull_requests" ADD CONSTRAINT "code_host_pull_requests_repository_id_code_host_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_host_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_repositories" ADD CONSTRAINT "code_host_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_repositories" ADD CONSTRAINT "code_host_repositories_installation_id_code_host_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."code_host_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_repository_projects" ADD CONSTRAINT "code_host_repository_projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_repository_projects" ADD CONSTRAINT "code_host_repository_projects_repository_id_code_host_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_host_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_repository_projects" ADD CONSTRAINT "code_host_repository_projects_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_host_repository_projects" ADD CONSTRAINT "code_host_repository_projects_connected_by_user_id_users_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_host_branch_items_item_index" ON "code_host_branch_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_host_branches_name_unique" ON "code_host_branches" USING btree ("repository_id","name");--> statement-breakpoint
CREATE INDEX "code_host_commit_items_item_index" ON "code_host_commit_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_host_commits_sha_unique" ON "code_host_commits" USING btree ("repository_id","sha");--> statement-breakpoint
CREATE UNIQUE INDEX "code_host_deliveries_delivery_unique" ON "code_host_deliveries" USING btree ("organization_id","delivery_id");--> statement-breakpoint
CREATE INDEX "code_host_deliveries_received_index" ON "code_host_deliveries" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "code_host_deliveries_status_index" ON "code_host_deliveries" USING btree ("status","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "code_host_installations_github_unique" ON "code_host_installations" USING btree ("organization_id","github_installation_id");--> statement-breakpoint
CREATE INDEX "code_host_pull_request_items_item_index" ON "code_host_pull_request_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_host_pull_requests_number_unique" ON "code_host_pull_requests" USING btree ("repository_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "code_host_repositories_github_unique" ON "code_host_repositories" USING btree ("organization_id","github_repository_id");--> statement-breakpoint
CREATE INDEX "code_host_repositories_installation_index" ON "code_host_repositories" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "code_host_repository_projects_project_index" ON "code_host_repository_projects" USING btree ("project_id");