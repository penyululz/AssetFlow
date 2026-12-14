-- The reporting time zone can be set under Settings (owner, 14 Dec 2026). The database reads the same setting,
-- so a date stated for an item ("in the lab since") starts at midnight in that zone, as everything else does.
-- Malaysia time when nothing, or something unknown, is stored.
CREATE OR REPLACE FUNCTION lr_time_zone() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(
    (SELECT s.value #>> '{}' FROM settings s WHERE s.key = 'timeZone' AND EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = s.value #>> '{}')),
    'Asia/Kuala_Lumpur')
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lr_time_zone() TO labreport_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lr_item_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  moment timestamptz := clock_timestamp();
  since timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.lab_id = OLD.lab_id AND NEW.quantity = OLD.quantity AND NEW.lifecycle = OLD.lifecycle
     AND (NEW.archived_at IS NULL) = (OLD.archived_at IS NULL) AND NEW.kind = OLD.kind AND NEW.tracking = OLD.tracking THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.in_lab_since IS NOT NULL THEN
    since := NEW.in_lab_since::timestamp AT TIME ZONE lr_time_zone();
    IF since < moment THEN
      INSERT INTO item_state_history (item_id, lab_id, quantity, lifecycle, archived, kind, tracking, valid_from, recorded_at, assumed)
      VALUES (NEW.id, NEW.lab_id, NEW.quantity, NEW.lifecycle, NEW.archived_at IS NOT NULL, NEW.kind, NEW.tracking, since, moment, true);
      RETURN NEW;
    END IF;
  END IF;
  -- One instant closes the old state and opens the new one, so there is never a gap or an overlap.
  UPDATE item_state_history SET valid_to = moment WHERE item_id = NEW.id AND valid_to IS NULL;
  INSERT INTO item_state_history (item_id, lab_id, quantity, lifecycle, archived, kind, tracking, valid_from, recorded_at)
  VALUES (NEW.id, NEW.lab_id, NEW.quantity, NEW.lifecycle, NEW.archived_at IS NOT NULL, NEW.kind, NEW.tracking, moment, moment);
  RETURN NEW;
END $$;
