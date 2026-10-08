CREATE TABLE "item_state_history" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "item_state_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" uuid NOT NULL,
	"lab_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"lifecycle" text NOT NULL,
	"archived" boolean NOT NULL,
	"kind" text NOT NULL,
	"tracking" text NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_to" timestamp with time zone,
	"assumed" boolean DEFAULT false NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assessments" ADD COLUMN "assessed_quantity" integer;--> statement-breakpoint
ALTER TABLE "assessments" ADD COLUMN "pool_revision" integer;--> statement-breakpoint
ALTER TABLE "issue_events" ADD COLUMN "lab_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "pool_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_order_events" ADD COLUMN "lab_id" uuid;--> statement-breakpoint
ALTER TABLE "item_state_history" ADD CONSTRAINT "item_state_history_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_state_history" ADD CONSTRAINT "item_state_history_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_state_history_item_idx" ON "item_state_history" USING btree ("item_id","valid_from");--> statement-breakpoint
CREATE INDEX "item_state_history_lab_idx" ON "item_state_history" USING btree ("lab_id","valid_from");--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_events" ADD CONSTRAINT "work_order_events_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Keeps item_state_history. Runs with the owner's rights, so the application role can read the history but never write it.
CREATE FUNCTION lr_item_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE moment timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.lab_id = OLD.lab_id AND NEW.quantity = OLD.quantity AND NEW.lifecycle = OLD.lifecycle
     AND (NEW.archived_at IS NULL) = (OLD.archived_at IS NULL) AND NEW.kind = OLD.kind AND NEW.tracking = OLD.tracking THEN
    RETURN NEW;
  END IF;
  -- One instant closes the old state and opens the new one, so there is never a gap or an overlap.
  UPDATE item_state_history SET valid_to = moment WHERE item_id = NEW.id AND valid_to IS NULL;
  INSERT INTO item_state_history (item_id, lab_id, quantity, lifecycle, archived, kind, tracking, valid_from, recorded_at)
  VALUES (NEW.id, NEW.lab_id, NEW.quantity, NEW.lifecycle, NEW.archived_at IS NOT NULL, NEW.kind, NEW.tracking, moment, moment);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_history AFTER INSERT OR UPDATE ON items FOR EACH ROW EXECUTE FUNCTION lr_item_history();
--> statement-breakpoint
-- Items that already exist get one row from the day they were created. What they were before today is not
-- known, only assumed to be what they are now, and the row says so.
INSERT INTO item_state_history (item_id, lab_id, quantity, lifecycle, archived, kind, tracking, valid_from, assumed)
SELECT id, lab_id, quantity, lifecycle, archived_at IS NOT NULL, kind, tracking, created_at, true FROM items;
--> statement-breakpoint
GRANT SELECT ON item_state_history TO labreport_app;
--> statement-breakpoint
-- A record's pool revision changes whenever its number of units does.
CREATE FUNCTION lr_pool_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity IS DISTINCT FROM OLD.quantity THEN NEW.pool_revision := OLD.pool_revision + 1; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_pool_revision BEFORE UPDATE ON items FOR EACH ROW EXECUTE FUNCTION lr_pool_revision();
--> statement-breakpoint
-- Events recorded so far get the lab their item is in today: the only lab known for them.
ALTER TABLE issue_events DISABLE TRIGGER issue_events_append_only;
--> statement-breakpoint
UPDATE issue_events e SET lab_id = i.lab_id FROM issues s JOIN items i ON i.id = s.item_id WHERE s.id = e.issue_id AND e.lab_id IS NULL;
--> statement-breakpoint
ALTER TABLE issue_events ENABLE TRIGGER issue_events_append_only;
--> statement-breakpoint
ALTER TABLE work_order_events DISABLE TRIGGER work_order_events_append_only;
--> statement-breakpoint
UPDATE work_order_events e SET lab_id = i.lab_id FROM work_orders w JOIN items i ON i.id = w.item_id WHERE w.id = e.work_order_id AND e.lab_id IS NULL;
--> statement-breakpoint
ALTER TABLE work_order_events ENABLE TRIGGER work_order_events_append_only;
--> statement-breakpoint
-- Every issue and work-order event records the lab its item was in at that moment, and tells open screens
-- that the item changed. Done here, in the database, so it holds for every path that writes an event.
CREATE FUNCTION lr_event_lab() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item uuid; lab uuid;
BEGIN
  IF TG_TABLE_NAME = 'issue_events' THEN
    SELECT i.id, i.lab_id INTO item, lab FROM issues s JOIN items i ON i.id = s.item_id WHERE s.id = NEW.issue_id;
  ELSE
    SELECT i.id, i.lab_id INTO item, lab FROM work_orders w JOIN items i ON i.id = w.item_id WHERE w.id = NEW.work_order_id;
  END IF;
  IF NEW.lab_id IS NULL THEN NEW.lab_id := lab; END IF;
  INSERT INTO changes (entity, entity_id, lab_id) VALUES ('item', item::text, lab);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER issue_events_lab BEFORE INSERT ON issue_events FOR EACH ROW EXECUTE FUNCTION lr_event_lab();
--> statement-breakpoint
CREATE TRIGGER work_order_events_lab BEFORE INSERT ON work_order_events FOR EACH ROW EXECUTE FUNCTION lr_event_lab();
--> statement-breakpoint
-- An assessment or a checkout changes what is shown about its item (condition, availability, custody).
CREATE FUNCTION lr_publish_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO changes (entity, entity_id, lab_id) SELECT 'item', i.id::text, i.lab_id FROM items i WHERE i.id = NEW.item_id;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER assessments_publish AFTER INSERT ON assessments FOR EACH ROW EXECUTE FUNCTION lr_publish_item();
--> statement-breakpoint
CREATE TRIGGER checkouts_publish AFTER INSERT OR UPDATE ON checkouts FOR EACH ROW EXECUTE FUNCTION lr_publish_item();