CREATE TABLE "item_tags" (
	"tag_lower" text PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_ck";--> statement-breakpoint
ALTER TABLE "transfer_lines" DROP CONSTRAINT "transfer_lines_accounted_ck";--> statement-breakpoint
ALTER TABLE "transfer_orders" DROP CONSTRAINT "transfer_orders_status_ck";--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- This constraint was already added by hand in an earlier migration; replace it rather than add it twice.
ALTER TABLE "items" DROP CONSTRAINT IF EXISTS "items_lifecycle_ck";--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_lifecycle_ck" CHECK ("items"."lifecycle" in ('active','retired','disposed','lost'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_ck" CHECK ("stock_movements"."kind" in ('opening','receive','use','adjust','dispose','transfer_out','transfer_in'));--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_accounted_ck" CHECK ("transfer_lines"."received_quantity" >= 0 and "transfer_lines"."returned_quantity" >= 0 and "transfer_lines"."written_off_quantity" >= 0 and "transfer_lines"."received_quantity" + "transfer_lines"."returned_quantity" + "transfer_lines"."written_off_quantity" <= "transfer_lines"."quantity");--> statement-breakpoint
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_status_ck" CHECK ("transfer_orders"."status" in ('in_transit','partially_received','closed_unresolved','received','cancelled'));
--> statement-breakpoint
GRANT SELECT, INSERT ON item_tags TO labreport_app;
--> statement-breakpoint
INSERT INTO item_tags (tag_lower, item_id) SELECT lower(tag), id FROM items ON CONFLICT (tag_lower) DO NOTHING;
--> statement-breakpoint
-- Reserves each tag for the item that first used it. Another item asking for it gets the same
-- error as a duplicate current tag, so every write path (forms, batch, transfers) is covered.
CREATE FUNCTION lr_reserve_tag() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  holder uuid;
BEGIN
  SELECT item_id INTO holder FROM item_tags WHERE tag_lower = lower(NEW.tag);
  IF holder IS NULL THEN
    INSERT INTO item_tags (tag_lower, item_id) VALUES (lower(NEW.tag), NEW.id);
  ELSIF holder <> NEW.id THEN
    RAISE EXCEPTION 'tag % is reserved for another item', NEW.tag USING ERRCODE = '23505', CONSTRAINT = 'items_tag_lower_uq';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_reserve_tag AFTER INSERT OR UPDATE OF tag ON items FOR EACH ROW EXECUTE FUNCTION lr_reserve_tag();
--> statement-breakpoint
CREATE TRIGGER item_tags_append_only BEFORE UPDATE OR DELETE ON item_tags FOR EACH ROW EXECUTE FUNCTION lr_append_only();
