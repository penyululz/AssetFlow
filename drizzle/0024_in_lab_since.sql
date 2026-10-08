ALTER TABLE "items" ADD COLUMN "in_lab_since" date;
--> statement-breakpoint
-- A record made for something the lab already had starts its history on the stated date, not today.
-- That earlier part is marked as assumed: it is what the lab said, not something this system observed.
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
    since := NEW.in_lab_since::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur';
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
--> statement-breakpoint
-- The stated date is fixed when the record is made.
CREATE FUNCTION lr_in_lab_since_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.in_lab_since IS DISTINCT FROM OLD.in_lab_since THEN RAISE EXCEPTION 'in_lab_since is set when the record is made and cannot be changed'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_in_lab_since_fixed BEFORE UPDATE OF in_lab_since ON items FOR EACH ROW EXECUTE FUNCTION lr_in_lab_since_fixed();