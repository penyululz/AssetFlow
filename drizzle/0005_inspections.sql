CREATE TABLE "inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lab_id" uuid NOT NULL,
	"week_ending" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"notes" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inspections_status_ck" CHECK ("inspections"."status" in ('draft','submitted','returned','approved')),
	CONSTRAINT "inspections_friday_ck" CHECK (extract(isodow from "inspections"."week_ending") = 5)
);
--> statement-breakpoint
CREATE TABLE "observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"presence" text NOT NULL,
	"condition" text NOT NULL,
	"note" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_by" uuid NOT NULL,
	"carried_from" uuid,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "observations_quantity_ck" CHECK ("observations"."quantity" >= 1),
	CONSTRAINT "observations_presence_ck" CHECK ("observations"."presence" in ('present','missing','loaned','under_repair')),
	CONSTRAINT "observations_condition_ck" CHECK ("observations"."condition" in ('working','needs_repair','not_working','incomplete','not_tested')),
	CONSTRAINT "observations_missing_ck" CHECK ("observations"."presence" <> 'missing' or "observations"."condition" = 'not_tested')
);
--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_inspection_id_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inspections_lab_week_uq" ON "inspections" USING btree ("lab_id","week_ending");--> statement-breakpoint
CREATE INDEX "observations_inspection_item_idx" ON "observations" USING btree ("inspection_id","item_id");--> statement-breakpoint
CREATE INDEX "observations_item_idx" ON "observations" USING btree ("item_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON inspections, observations TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER inspections_touch BEFORE UPDATE ON inspections FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
