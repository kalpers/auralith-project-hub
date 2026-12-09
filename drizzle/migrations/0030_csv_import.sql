CREATE TABLE "import_run_items" (
	"run_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"item_id" uuid NOT NULL,
	CONSTRAINT "import_run_items_run_id_row_number_pk" PRIMARY KEY("run_id","row_number")
);
--> statement-breakpoint
CREATE TABLE "import_run_problems" (
	"run_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"column_index" integer,
	"code" text NOT NULL,
	CONSTRAINT "import_run_problems_row_check" CHECK ("import_run_problems"."row_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"started_by_user_id" uuid NOT NULL,
	"state" text DEFAULT 'uploaded' NOT NULL,
	"header" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"mapping" jsonb,
	"file_text" text,
	"failed_csv" text,
	"job_id" uuid,
	"checked_ok" integer,
	"checked_failed" integer,
	"created" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "import_runs_state_check" CHECK ("import_runs"."state" in ('uploaded', 'checking', 'checked', 'running', 'done', 'cancelled', 'failed')),
	CONSTRAINT "import_runs_counts_check" CHECK ("import_runs"."row_count" >= 0 and "import_runs"."created" >= 0 and "import_runs"."failed" >= 0)
);
--> statement-breakpoint
ALTER TABLE "import_run_items" ADD CONSTRAINT "import_run_items_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_run_items" ADD CONSTRAINT "import_run_items_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_run_problems" ADD CONSTRAINT "import_run_problems_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_started_by_user_id_users_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_job_id_background_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."background_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_run_items_item_unique" ON "import_run_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "import_run_problems_run_index" ON "import_run_problems" USING btree ("run_id","row_number");--> statement-breakpoint
CREATE INDEX "import_runs_project_index" ON "import_runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "import_runs_user_index" ON "import_runs" USING btree ("started_by_user_id","created_at");