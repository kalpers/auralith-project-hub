-- Phase 18. Written by hand: functions and trigger changes that Drizzle can't express.

-- Purging trashed items after 30 days, and deleting an archived project (2.10, 1.6, Phase 18 C4),
-- is the one approved end of life for item history, work logs and workflow versions. The runtime role
-- still can't change or delete them: it can only call the functions below, which run as their owner.
-- Inside such a function current_user (the owner) differs from session_user (the caller), and only
-- then do the three append-only triggers let a DELETE through. UPDATE and TRUNCATE stay refused, and
-- audit_events (0001) is untouched: nothing here can remove an audit row.
CREATE OR REPLACE FUNCTION "refuse_history_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user <> session_user THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'work_item_history is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "refuse_work_log_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user <> session_user THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'item_work_logs is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "refuse_workflow_version_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user <> session_user THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'workflow_versions is append-only' USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint

-- Deletes the rows of a table that match a condition, after every row that refers to them, found
-- from the foreign keys, so a new table needs no change here. A table already on the path is skipped
-- (self references and cycles go in one statement, whose foreign keys are checked at its end).
CREATE FUNCTION "purge_cascade"(target regclass, condition text, path regclass[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  fk record;
BEGIN
  IF cardinality(path) > 8 THEN
    RAISE EXCEPTION 'purge is nested too deeply';
  END IF;
  FOR fk IN
    SELECT c.conrelid::regclass AS child, a.attname AS child_column, r.attname AS parent_column
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute r ON r.attrelid = c.confrelid AND r.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND c.confrelid = target AND cardinality(c.conkey) = 1
  LOOP
    IF fk.child = target OR fk.child = ANY (path) THEN
      CONTINUE;
    END IF;
    PERFORM purge_cascade(
      fk.child,
      format('%I in (select %I from %s where %s)', fk.child_column, fk.parent_column, target, condition),
      path || target
    );
  END LOOP;
  EXECUTE format('delete from %s where %s', target, condition);
END;
$$;
--> statement-breakpoint

-- Items and everything about them, in one batch. Children outside the batch keep their rows and lose
-- their parent. Only the two callers below use it.
CREATE FUNCTION "purge_item_batch"(item_ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF cardinality(item_ids) = 0 THEN
    RETURN 0;
  END IF;
  UPDATE work_items SET parent_id = NULL WHERE parent_id = ANY (item_ids) AND id <> ALL (item_ids);
  PERFORM purge_cascade('work_items'::regclass, format('id = any(%L::uuid[])', item_ids), ARRAY[]::regclass[]);
  RETURN cardinality(item_ids);
END;
$$;
--> statement-breakpoint

-- Items that have been in the trash, and only those.
CREATE FUNCTION "purge_trashed_items"(item_ids uuid[]) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT purge_item_batch(coalesce(array(
    SELECT id FROM work_items WHERE id = ANY (item_ids) AND deleted_at IS NOT NULL
  ), ARRAY[]::uuid[]));
$$;
--> statement-breakpoint

-- Some items of an archived project, and only of an archived one: ids from other projects are ignored.
-- Returns how many it removed.
CREATE FUNCTION "purge_project_items"(target_project uuid, item_ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = target_project AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'only an archived project can be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN purge_item_batch(coalesce(array(
    SELECT id FROM work_items WHERE project_id = target_project AND id = ANY (item_ids)
  ), ARRAY[]::uuid[]));
END;
$$;
--> statement-breakpoint

-- An archived project with no items left, and everything else that belongs to it.
CREATE FUNCTION "purge_project"(target_project uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = target_project AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'only an archived project can be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM work_items WHERE project_id = target_project) THEN
    RAISE EXCEPTION 'the project still has items' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM purge_cascade('projects'::regclass, format('id = %L::uuid', target_project), ARRAY[]::regclass[]);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "purge_cascade"(regclass, text, regclass[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "purge_item_batch"(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "purge_trashed_items"(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "purge_project_items"(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "purge_project"(uuid) FROM PUBLIC;
