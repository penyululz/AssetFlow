CREATE TABLE "transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"returned_quantity" integer DEFAULT 0 NOT NULL,
	"received_item_id" uuid,
	"received_by" uuid,
	"received_at" timestamp with time zone,
	CONSTRAINT "transfer_lines_quantity_ck" CHECK ("transfer_lines"."quantity" >= 1),
	CONSTRAINT "transfer_lines_accounted_ck" CHECK ("transfer_lines"."received_quantity" >= 0 and "transfer_lines"."returned_quantity" >= 0 and "transfer_lines"."received_quantity" + "transfer_lines"."returned_quantity" <= "transfer_lines"."quantity")
);
--> statement-breakpoint
CREATE TABLE "transfer_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "transfer_orders_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"from_lab_id" uuid NOT NULL,
	"to_lab_id" uuid NOT NULL,
	"status" text DEFAULT 'in_transit' NOT NULL,
	"note" text,
	"close_note" text,
	"discrepancy" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "transfer_orders_status_ck" CHECK ("transfer_orders"."status" in ('in_transit','partially_received','received','cancelled')),
	CONSTRAINT "transfer_orders_labs_ck" CHECK ("transfer_orders"."from_lab_id" <> "transfer_orders"."to_lab_id")
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "lifecycle" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "retire_reason" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "transit_order_id" uuid;--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_order_id_transfer_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."transfer_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_received_item_id_items_id_fk" FOREIGN KEY ("received_item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_lines" ADD CONSTRAINT "transfer_lines_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_from_lab_id_labs_id_fk" FOREIGN KEY ("from_lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_to_lab_id_labs_id_fk" FOREIGN KEY ("to_lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_lines_order_item_uq" ON "transfer_lines" USING btree ("order_id","item_id");--> statement-breakpoint
CREATE INDEX "transfer_orders_labs_idx" ON "transfer_orders" USING btree ("from_lab_id","to_lab_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON transfer_orders, transfer_lines TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER transfer_orders_touch BEFORE UPDATE ON transfer_orders FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
-- Check constraints on existing tables are not produced by the generator; added by hand.
ALTER TABLE "items" ADD CONSTRAINT "items_lifecycle_ck" CHECK ("lifecycle" in ('active','retired','disposed'));
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_ck";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_ck" CHECK ("kind" in ('opening','receive','use','adjust','dispose','transfer_out','transfer_in'));
