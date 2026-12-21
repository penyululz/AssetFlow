CREATE TABLE "audit_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audit_id" uuid NOT NULL,
	"place_id" uuid NOT NULL,
	"item_id" uuid,
	"scanned_text" text NOT NULL,
	"result" text NOT NULL,
	"quantity" integer,
	"expected_quantity" integer,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_lines_result_ck" CHECK ("audit_lines"."result" in ('found','moved','wrong_place','other_site','unexpected','missing'))
);
--> statement-breakpoint
CREATE TABLE "audit_places" (
	"audit_id" uuid NOT NULL,
	"place_id" uuid NOT NULL,
	"done_at" timestamp with time zone DEFAULT now(),
	"done_by" uuid,
	"missing" integer,
	CONSTRAINT "audit_places_audit_id_place_id_pk" PRIMARY KEY("audit_id","place_id"),
	CONSTRAINT "audit_places_done_ck" CHECK (("audit_places"."done_at" is null) = ("audit_places"."done_by" is null))
);
--> statement-breakpoint
CREATE TABLE "audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lab_id" uuid NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "audits_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"status" text DEFAULT 'open' NOT NULL,
	"note" text,
	"cancel_reason" text,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_by" uuid,
	"finished_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "audits_status_ck" CHECK ("audits"."status" in ('open','finished','cancelled')),
	CONSTRAINT "audits_note_ck" CHECK ("audits"."note" is null or char_length("audits"."note") <= 500),
	CONSTRAINT "audits_cancel_reason_ck" CHECK ("audits"."cancel_reason" is null or char_length("audits"."cancel_reason") <= 300)
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "last_verified_at" date;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "last_verified_audit_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_lines" ADD CONSTRAINT "audit_lines_audit_id_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_lines" ADD CONSTRAINT "audit_lines_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_lines" ADD CONSTRAINT "audit_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_lines" ADD CONSTRAINT "audit_lines_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_places" ADD CONSTRAINT "audit_places_audit_id_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_places" ADD CONSTRAINT "audit_places_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_places" ADD CONSTRAINT "audit_places_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audits" ADD CONSTRAINT "audits_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audits" ADD CONSTRAINT "audits_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audits" ADD CONSTRAINT "audits_finished_by_users_id_fk" FOREIGN KEY ("finished_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_lines_item_uq" ON "audit_lines" USING btree ("audit_id","item_id") WHERE "audit_lines"."item_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_lines_unexpected_uq" ON "audit_lines" USING btree ("audit_id",lower("scanned_text")) WHERE "audit_lines"."item_id" is null and "audit_lines"."result" = 'unexpected';--> statement-breakpoint
CREATE INDEX "audit_lines_audit_idx" ON "audit_lines" USING btree ("audit_id","place_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audits_one_open_uq" ON "audits" USING btree ("lab_id") WHERE "audits"."status" = 'open';--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_last_verified_audit_id_audits_id_fk" FOREIGN KEY ("last_verified_audit_id") REFERENCES "public"."audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Like places and people: the application reads, adds and changes audits; nothing deletes one except lr_delete_lab.
GRANT SELECT, INSERT, UPDATE ON audits, audit_places, audit_lines TO labreport_app;
--> statement-breakpoint
-- The 0036 body of lr_delete_item with one more line: an audit line that named the item keeps its text and loses the link.
CREATE OR REPLACE FUNCTION lr_delete_item(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  lab uuid;
  orders uuid[];
BEGIN
  SELECT lab_id INTO lab FROM items WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  PERFORM set_config('lr.purging', 'on', true);

  UPDATE purchase_requests SET item_id = NULL WHERE item_id = target;
  UPDATE purchase_requests SET issue_id = NULL WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE purchase_requests SET work_order_id = NULL WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  UPDATE checklist_responses SET issue_id = NULL WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE items SET split_from_item_id = NULL WHERE split_from_item_id = target;
  UPDATE work_orders SET issue_id = NULL WHERE item_id <> target AND issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE work_orders SET assessment_id = NULL WHERE item_id <> target AND assessment_id IN (SELECT id FROM assessments WHERE item_id = target);

  DELETE FROM work_order_actions WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  DELETE FROM work_order_events WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  DELETE FROM work_orders WHERE item_id = target;
  DELETE FROM issue_events WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  DELETE FROM issue_type_links WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  DELETE FROM issues WHERE item_id = target;

  DELETE FROM assessment_attachments WHERE assessment_id IN (SELECT id FROM assessments WHERE item_id = target);
  DELETE FROM item_attachments WHERE item_id = target;
  -- An audit keeps its lines: the line loses the link to the item and keeps the text that was scanned.
  UPDATE audit_lines SET item_id = NULL WHERE item_id = target;
  DELETE FROM assessment_findings WHERE assessment_id IN (SELECT id FROM assessments WHERE item_id = target);
  DELETE FROM assessment_groups WHERE assessment_id IN (SELECT id FROM assessments WHERE item_id = target);
  DELETE FROM assessments WHERE item_id = target;

  DELETE FROM checkout_returns WHERE checkout_id IN (SELECT id FROM checkouts WHERE item_id = target);
  DELETE FROM checkouts WHERE item_id = target;
  DELETE FROM checkout_requests WHERE item_id = target;

  -- A transfer order can hold other items too: only this item's lines go, and the order only if none are left.
  SELECT array_agg(DISTINCT order_id) INTO orders FROM transfer_lines WHERE item_id = target;
  DELETE FROM transfer_resolutions WHERE line_id IN (SELECT id FROM transfer_lines WHERE item_id = target);
  DELETE FROM transfer_lines WHERE item_id = target;
  UPDATE transfer_lines SET received_item_id = NULL WHERE received_item_id = target;
  DELETE FROM transfer_resolutions WHERE order_id = ANY (coalesce(orders, '{}'))
     AND NOT EXISTS (SELECT 1 FROM transfer_lines l WHERE l.order_id = transfer_resolutions.order_id);
  DELETE FROM transfer_orders WHERE id = ANY (coalesce(orders, '{}'))
     AND NOT EXISTS (SELECT 1 FROM transfer_lines l WHERE l.order_id = transfer_orders.id);
  DELETE FROM transfers WHERE item_id = target;

  DELETE FROM stock_movements WHERE item_id = target;
  DELETE FROM observations WHERE item_id = target;
  DELETE FROM licence_seats WHERE item_id = target;
  DELETE FROM item_tags WHERE item_id = target;
  DELETE FROM item_state_history WHERE item_id = target;
  DELETE FROM items WHERE id = target;
  -- Other open screens learn that it is gone at their next check for changes.
  INSERT INTO changes (entity, entity_id, lab_id) VALUES ('item', target::text, lab);
  PERFORM set_config('lr.purging', 'off', true);
END $$;
--> statement-breakpoint
-- The 0034 body of lr_delete_lab with the site's audits removed too.
CREATE OR REPLACE FUNCTION lr_delete_lab(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM labs WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  PERFORM set_config('lr.purging', 'on', true);
  DELETE FROM checklist_responses
   WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target)
      OR template_id IN (SELECT id FROM checklist_templates WHERE lab_id = target);
  DELETE FROM observations WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target);
  UPDATE assessments SET inspection_id = NULL WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target);
  DELETE FROM report_revisions WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target);
  DELETE FROM inspections WHERE lab_id = target;
  DELETE FROM checklist_templates WHERE lab_id = target;
  DELETE FROM jobs WHERE lab_id = target;
  UPDATE files SET lab_id = NULL WHERE lab_id = target;
  DELETE FROM tag_counters WHERE lab_id = target;
  -- The site's audits go with it: the last-verified link to them first (whatever site the item is in now), then lines, rooms and the audits.
  UPDATE items SET last_verified_audit_id = NULL WHERE last_verified_audit_id IN (SELECT id FROM audits WHERE lab_id = target);
  DELETE FROM audit_lines WHERE audit_id IN (SELECT id FROM audits WHERE lab_id = target);
  DELETE FROM audit_places WHERE audit_id IN (SELECT id FROM audits WHERE lab_id = target);
  DELETE FROM audits WHERE lab_id = target;
  DELETE FROM labs WHERE id = target;
  INSERT INTO changes (entity, entity_id, lab_id) VALUES ('lab', target::text, target);
  PERFORM set_config('lr.purging', 'off', true);
END $$;
--> statement-breakpoint
-- The 0030 body of lr_delete_place, refusing a place that any audit names: an audit keeps where it looked.
CREATE OR REPLACE FUNCTION lr_delete_place(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM places WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  IF EXISTS (SELECT 1 FROM audit_places WHERE place_id = target) OR EXISTS (SELECT 1 FROM audit_lines WHERE place_id = target) THEN
    RAISE EXCEPTION 'named in an audit: %', target;
  END IF;
  DELETE FROM places WHERE id = target;
END $$;
--> statement-breakpoint
-- As in 0030, 0034 and 0036: only the application may run them, and they run with the owner's rights.
REVOKE ALL ON FUNCTION lr_delete_item(uuid), lr_delete_lab(uuid), lr_delete_place(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lr_delete_item(uuid), lr_delete_lab(uuid), lr_delete_place(uuid) TO labreport_app;
