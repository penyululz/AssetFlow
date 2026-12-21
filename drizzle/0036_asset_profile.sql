CREATE TABLE "item_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"document_type" text,
	"caption" text,
	"added_by" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	"remove_reason" text,
	CONSTRAINT "item_attachments_kind_ck" CHECK ("item_attachments"."kind" in ('main_photo','serial_photo','photo','document')),
	CONSTRAINT "item_attachments_document_ck" CHECK (("item_attachments"."kind" = 'document') = ("item_attachments"."document_type" is not null)),
	CONSTRAINT "item_attachments_document_type_ck" CHECK ("item_attachments"."document_type" is null or "item_attachments"."document_type" in ('invoice','receipt','manual','warranty','service','other'))
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"position" text,
	"department" text,
	"phone" text,
	"email" text,
	"note" text,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "people_name_ck" CHECK (char_length("people"."name") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "asset_number" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "person_id" uuid;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_attachments" ADD CONSTRAINT "item_attachments_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_attachments_item_idx" ON "item_attachments" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "item_attachments_file_idx" ON "item_attachments" USING btree ("file_id");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "items_asset_number_uq" ON "items" USING btree (lower(regexp_replace("asset_number", '\s', '', 'g'))) WHERE "items"."archived_at" is null and "items"."asset_number" is not null;--> statement-breakpoint
-- One current main photo and one current serial photo per item. The application demotes the old one first; this is the backstop.
CREATE UNIQUE INDEX "item_attachments_one_current_uq" ON "item_attachments" USING btree ("item_id","kind") WHERE "item_attachments"."removed_at" is null and "item_attachments"."kind" in ('main_photo','serial_photo');--> statement-breakpoint
-- Searching brand and asset number finds text anywhere in them, as 0031 does for the other fields.
CREATE INDEX "items_brand_trgm" ON "items" USING gin ("brand" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "items_asset_number_trgm" ON "items" USING gin ("asset_number" gin_trgm_ops);
--> statement-breakpoint
-- Like places and custom fields: the application reads, adds and changes them; nothing deletes a person or an attachment.
GRANT SELECT, INSERT, UPDATE ON people, item_attachments TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER people_touch BEFORE UPDATE ON people FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
-- The 0034 body of lr_delete_item with one more line: the item's photo and document records go with it.
-- The files they pointed at keep their rows (a file may be shown elsewhere, and file records are never deleted).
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
-- As in 0030 and 0034: only the application may run it, and it runs with the owner's rights.
REVOKE ALL ON FUNCTION lr_delete_item(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lr_delete_item(uuid) TO labreport_app;
--> statement-breakpoint
-- A person who was never in charge of anything. The application refuses the delete first (lib/server/delete.ts);
-- like the other lr_delete_* functions this is the only route, since the application role cannot DELETE from people.
CREATE FUNCTION lr_delete_person(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM people WHERE id = target AND NOT active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not inactive: %', target; END IF;
  IF EXISTS (SELECT 1 FROM items WHERE person_id = target) THEN RAISE EXCEPTION 'in charge of an item: %', target; END IF;
  -- The history is append-only: it must not be left naming a person who no longer exists.
  IF EXISTS (SELECT 1 FROM audit_events WHERE action = 'item.person' AND (detail->>'from' = target::text OR detail->>'to' = target::text)) THEN
    RAISE EXCEPTION 'named in the history of an item: %', target;
  END IF;
  DELETE FROM people WHERE id = target;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lr_delete_person(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lr_delete_person(uuid) TO labreport_app;
