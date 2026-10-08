CREATE TABLE "places" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lab_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type_id" uuid,
	"parent_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "place_id" uuid;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_type_id_ref_options_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "places_lab_idx" ON "places" USING btree ("lab_id");
--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_parent_id_places_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."places"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_parent_ck" CHECK (parent_id IS NULL OR parent_id <> id);
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- A place name is used once among the places directly inside the same place of a lab.
CREATE UNIQUE INDEX places_name_uq ON places (lab_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE archived_at IS NULL;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON places TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER places_touch BEFORE UPDATE ON places FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
-- An item that moves to another lab is no longer in a place of the lab it left.
CREATE FUNCTION lr_place_follows_lab() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lab_id IS DISTINCT FROM OLD.lab_id AND NEW.place_id IS NOT DISTINCT FROM OLD.place_id THEN NEW.place_id := NULL; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_place_follows_lab BEFORE UPDATE OF lab_id ON items FOR EACH ROW EXECUTE FUNCTION lr_place_follows_lab();