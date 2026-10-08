CREATE TABLE "ref_fields" (
	"key" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"selection" text,
	"stored_on" text,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ref_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"field" text NOT NULL,
	"seed_key" text,
	"label" text NOT NULL,
	"description" text,
	"parent_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "product_type_id" uuid;--> statement-breakpoint
ALTER TABLE "ref_options" ADD CONSTRAINT "ref_options_field_ref_fields_key_fk" FOREIGN KEY ("field") REFERENCES "public"."ref_fields"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ref_options_seed_key_uq" ON "ref_options" USING btree ("seed_key");--> statement-breakpoint
CREATE INDEX "ref_options_field_idx" ON "ref_options" USING btree ("field","parent_id","sort_order");
--> statement-breakpoint
ALTER TABLE "ref_options" ADD CONSTRAINT "ref_options_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "ref_options"("id");
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_product_type_fk" FOREIGN KEY ("product_type_id") REFERENCES "ref_options"("id");
--> statement-breakpoint
CREATE INDEX "items_product_type_idx" ON "items" ("product_type_id");
--> statement-breakpoint
GRANT SELECT ON ref_fields TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON ref_options TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER ref_options_touch BEFORE UPDATE ON ref_options FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
