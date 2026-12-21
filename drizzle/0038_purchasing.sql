CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"normalized" text NOT NULL,
	"contact" text,
	"phone" text,
	"email" text,
	"address" text,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "receipt_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "purchase_supplier" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "purchase_reference" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "invoice_number" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "unit_cost_minor" bigint;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "warranty_provider" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "warranty_start" date;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "warranty_end" date;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "warranty_reference" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "warranty_notes" text;--> statement-breakpoint
ALTER TABLE "purchase_receipts" ADD COLUMN "invoice_number" text;--> statement-breakpoint
ALTER TABLE "purchase_receipts" ADD COLUMN "registered" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD COLUMN "supplier_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_normalized_uq" ON "suppliers" USING btree ("normalized");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_receipt_id_purchase_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."purchase_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "items_warranty_end_idx" ON "items" USING btree ("warranty_end");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_warranty_ck" CHECK ("items"."warranty_end" >= "items"."warranty_start");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_cost_ck" CHECK (("items"."unit_cost_minor" is null) = ("items"."currency" is null) and "items"."unit_cost_minor" >= 0);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON suppliers TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER suppliers_touch BEFORE UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
