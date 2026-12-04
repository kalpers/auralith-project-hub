CREATE TABLE "board_card_fields" (
	"board_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "board_card_fields_board_id_field_id_pk" PRIMARY KEY("board_id","field_id"),
	CONSTRAINT "board_card_fields_position_check" CHECK ("board_card_fields"."position" between 0 and 2)
);
--> statement-breakpoint
CREATE TABLE "custom_field_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "custom_field_options_field_id_unique" UNIQUE("field_id","id"),
	CONSTRAINT "custom_field_options_name_check" CHECK (length(trim("custom_field_options"."name")) > 0 and length("custom_field_options"."name") <= 60),
	CONSTRAINT "custom_field_options_position_check" CHECK ("custom_field_options"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "custom_fields" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"help" text DEFAULT '' NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_fields_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "custom_fields_type_check" CHECK ("custom_fields"."type" in ('short-text', 'long-text', 'number', 'date', 'date-time', 'single-choice', 'multiple-choice', 'person', 'people', 'checkbox', 'url')),
	CONSTRAINT "custom_fields_name_check" CHECK (length(trim("custom_fields"."name")) > 0 and length("custom_fields"."name") <= 40),
	CONSTRAINT "custom_fields_help_check" CHECK (length("custom_fields"."help") <= 200)
);
--> statement-breakpoint
CREATE TABLE "project_item_type_fields" (
	"project_id" uuid NOT NULL,
	"item_type_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	CONSTRAINT "project_item_type_fields_project_id_item_type_id_field_id_pk" PRIMARY KEY("project_id","item_type_id","field_id"),
	CONSTRAINT "project_item_type_fields_position_check" CHECK ("project_item_type_fields"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "work_item_field_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"field_type" text NOT NULL,
	"text_value" text,
	"number_value" numeric(16, 4),
	"date_value" date,
	"instant_value" timestamp with time zone,
	"option_id" uuid,
	"user_id" uuid,
	"boolean_value" boolean,
	"rich_value" jsonb,
	"rich_schema" integer,
	CONSTRAINT "work_item_field_values_one_check" CHECK (num_nonnulls("work_item_field_values"."text_value", "work_item_field_values"."number_value", "work_item_field_values"."date_value", "work_item_field_values"."instant_value", "work_item_field_values"."option_id", "work_item_field_values"."user_id", "work_item_field_values"."boolean_value", "work_item_field_values"."rich_value") = 1),
	CONSTRAINT "work_item_field_values_kind_check" CHECK (case field_type when 'short-text' then text_value is not null when 'long-text' then rich_value is not null when 'number' then number_value is not null when 'date' then date_value is not null when 'date-time' then instant_value is not null when 'single-choice' then option_id is not null when 'multiple-choice' then option_id is not null when 'person' then user_id is not null when 'people' then user_id is not null when 'checkbox' then boolean_value is not null when 'url' then text_value is not null else false end),
	CONSTRAINT "work_item_field_values_rich_check" CHECK (("work_item_field_values"."rich_value" is null) = ("work_item_field_values"."rich_schema" is null)),
	CONSTRAINT "work_item_field_values_boolean_check" CHECK ("work_item_field_values"."boolean_value" is null or "work_item_field_values"."boolean_value"),
	CONSTRAINT "work_item_field_values_type_check" CHECK ("work_item_field_values"."field_type" in ('short-text', 'long-text', 'number', 'date', 'date-time', 'single-choice', 'multiple-choice', 'person', 'people', 'checkbox', 'url'))
);
--> statement-breakpoint
ALTER TABLE "work_item_history" DROP CONSTRAINT "work_item_history_field_check";--> statement-breakpoint
ALTER TABLE "board_card_fields" ADD CONSTRAINT "board_card_fields_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_card_fields" ADD CONSTRAINT "board_card_fields_field_id_custom_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."custom_fields"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_options" ADD CONSTRAINT "custom_field_options_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_options" ADD CONSTRAINT "custom_field_options_field_id_custom_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."custom_fields"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_item_type_fields" ADD CONSTRAINT "project_item_type_fields_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_item_type_fields" ADD CONSTRAINT "project_item_type_fields_item_type_id_item_types_id_fk" FOREIGN KEY ("item_type_id") REFERENCES "public"."item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_item_type_fields" ADD CONSTRAINT "project_item_type_fields_field_id_custom_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."custom_fields"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_field_values" ADD CONSTRAINT "work_item_field_values_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_field_values" ADD CONSTRAINT "work_item_field_values_item_id_work_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_field_values" ADD CONSTRAINT "work_item_field_values_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_field_values" ADD CONSTRAINT "work_item_field_values_field_fk" FOREIGN KEY ("field_id","field_type") REFERENCES "public"."custom_fields"("id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_field_values" ADD CONSTRAINT "work_item_field_values_option_fk" FOREIGN KEY ("field_id","option_id") REFERENCES "public"."custom_field_options"("field_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_card_fields_field_index" ON "board_card_fields" USING btree ("field_id");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_field_options_name_unique" ON "custom_field_options" USING btree ("field_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "custom_fields_name_unique" ON "custom_fields" USING btree ("organization_id",lower("name"));--> statement-breakpoint
CREATE INDEX "project_item_type_fields_field_index" ON "project_item_type_fields" USING btree ("field_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_field_values_single_unique" ON "work_item_field_values" USING btree ("item_id","field_id") WHERE "work_item_field_values"."field_type" not in ('multiple-choice', 'people');--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_field_values_option_unique" ON "work_item_field_values" USING btree ("item_id","field_id","option_id") WHERE "work_item_field_values"."option_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_field_values_user_unique" ON "work_item_field_values" USING btree ("item_id","field_id","user_id") WHERE "work_item_field_values"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_item_index" ON "work_item_field_values" USING btree ("item_id","field_id");--> statement-breakpoint
CREATE INDEX "work_item_field_values_text_index" ON "work_item_field_values" USING btree ("field_id",lower("text_value")) WHERE "work_item_field_values"."text_value" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_number_index" ON "work_item_field_values" USING btree ("field_id","number_value") WHERE "work_item_field_values"."number_value" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_date_index" ON "work_item_field_values" USING btree ("field_id","date_value") WHERE "work_item_field_values"."date_value" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_instant_index" ON "work_item_field_values" USING btree ("field_id","instant_value") WHERE "work_item_field_values"."instant_value" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_option_index" ON "work_item_field_values" USING btree ("option_id") WHERE "work_item_field_values"."option_id" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_user_index" ON "work_item_field_values" USING btree ("user_id") WHERE "work_item_field_values"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "work_item_field_values_boolean_index" ON "work_item_field_values" USING btree ("field_id") WHERE "work_item_field_values"."boolean_value" is not null;--> statement-breakpoint
ALTER TABLE "work_item_history" ADD CONSTRAINT "work_item_history_field_check" CHECK ("work_item_history"."field" in ('summary', 'description', 'type', 'priority', 'assignee', 'labels', 'startDate', 'dueDate', 'estimate', 'created', 'restriction', 'status', 'status-moved', 'resolution', 'sprint', 'parent', 'link', 'custom-field'));