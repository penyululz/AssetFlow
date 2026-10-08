CREATE TABLE "transfer_resolutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"quantity" integer NOT NULL,
	"note" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfer_resolutions_kind_ck" CHECK ("transfer_resolutions"."kind" in ('returned_to_sender','never_dispatched','written_off','reported_lost')),
	CONSTRAINT "transfer_resolutions_quantity_ck" CHECK ("transfer_resolutions"."quantity" >= 1)
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "split_from_item_id" uuid;--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD COLUMN "written_off_quantity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD COLUMN "split" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transfer_orders" ADD COLUMN "legacy_restored" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transfer_resolutions" ADD CONSTRAINT "transfer_resolutions_order_id_transfer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."transfer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_resolutions" ADD CONSTRAINT "transfer_resolutions_line_id_transfer_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."transfer_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_resolutions" ADD CONSTRAINT "transfer_resolutions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transfer_resolutions_order_idx" ON "transfer_resolutions" USING btree ("order_id");
--> statement-breakpoint
GRANT SELECT, INSERT ON transfer_resolutions TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER transfer_resolutions_append_only BEFORE UPDATE OR DELETE ON transfer_resolutions FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
-- Check constraints on existing tables, changed by hand.
ALTER TABLE "items" DROP CONSTRAINT "items_lifecycle_ck";
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_lifecycle_ck" CHECK ("lifecycle" in ('active','retired','disposed','lost'));
--> statement-breakpoint
ALTER TABLE "transfer_orders" DROP CONSTRAINT "transfer_orders_status_ck";
--> statement-breakpoint
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_status_ck" CHECK ("status" in ('in_transit','partially_received','closed_unresolved','received','cancelled'));
--> statement-breakpoint
ALTER TABLE "transfer_lines" DROP CONSTRAINT "transfer_lines_accounted_ck";
--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_accounted_ck" CHECK ("received_quantity" >= 0 and "returned_quantity" >= 0 and "written_off_quantity" >= 0 and "received_quantity" + "returned_quantity" + "written_off_quantity" <= "quantity");
--> statement-breakpoint
-- Transfers closed under the earlier rule put undelivered units back on the sender's balance without evidence.
-- They are flagged for review, not corrected automatically: those units may since have been moved, used or counted.
UPDATE transfer_orders o SET legacy_restored = true
WHERE o.status = 'received' AND o.discrepancy AND EXISTS (SELECT 1 FROM transfer_lines l WHERE l.order_id = o.id AND l.returned_quantity > 0);
