CREATE TABLE "board_column_statuses" (
	"board_id" uuid NOT NULL,
	"column_id" uuid NOT NULL,
	"status_id" uuid NOT NULL,
	CONSTRAINT "board_column_statuses_board_id_status_id_pk" PRIMARY KEY("board_id","status_id")
);
--> statement-breakpoint
CREATE TABLE "board_columns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"card_limit" integer,
	CONSTRAINT "board_columns_name_check" CHECK (length(trim("board_columns"."name")) > 0 and length("board_columns"."name") <= 40),
	CONSTRAINT "board_columns_position_check" CHECK ("board_columns"."position" >= 0),
	CONSTRAINT "board_columns_limit_check" CHECK ("board_columns"."card_limit" is null or "board_columns"."card_limit" between 1 and 999)
);
--> statement-breakpoint
CREATE TABLE "boards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"hide_done_after_days" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boards_kind_check" CHECK ("boards"."kind" in ('scrum', 'kanban')),
	CONSTRAINT "boards_hide_done_check" CHECK ("boards"."hide_done_after_days" is null or ("boards"."kind" = 'kanban' and "boards"."hide_done_after_days" between 1 and 365))
);
--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "status_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "rank" text;--> statement-breakpoint
ALTER TABLE "board_column_statuses" ADD CONSTRAINT "board_column_statuses_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_column_statuses" ADD CONSTRAINT "board_column_statuses_column_id_board_columns_id_fk" FOREIGN KEY ("column_id") REFERENCES "public"."board_columns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_column_statuses" ADD CONSTRAINT "board_column_statuses_status_id_workflow_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."workflow_statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_columns" ADD CONSTRAINT "board_columns_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_columns" ADD CONSTRAINT "board_columns_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_column_statuses_column_index" ON "board_column_statuses" USING btree ("column_id");--> statement-breakpoint
CREATE INDEX "board_column_statuses_status_index" ON "board_column_statuses" USING btree ("status_id");--> statement-breakpoint
CREATE UNIQUE INDEX "board_columns_name_unique" ON "board_columns" USING btree ("board_id",lower("name"));--> statement-breakpoint
CREATE INDEX "board_columns_board_index" ON "board_columns" USING btree ("board_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "boards_project_unique" ON "boards" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_items_rank_unique" ON "work_items" USING btree ("project_id",("rank" collate "C"));