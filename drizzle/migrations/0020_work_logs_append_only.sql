-- Phase 12. Written by hand: a trigger Drizzle can't express.

-- Work logs are append-only (9.5, `README.md` 7.2, Phase 12 D14), like item history (0006). A
-- correction or removal is a new row (C4).
CREATE FUNCTION "refuse_work_log_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'item_work_logs is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "item_work_logs_append_only_row" BEFORE UPDATE OR DELETE ON "item_work_logs"
FOR EACH ROW EXECUTE FUNCTION "refuse_work_log_change"();
--> statement-breakpoint
CREATE TRIGGER "item_work_logs_append_only_truncate" BEFORE TRUNCATE ON "item_work_logs"
FOR EACH STATEMENT EXECUTE FUNCTION "refuse_work_log_change"();
