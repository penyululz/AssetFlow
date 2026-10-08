CREATE TABLE "licence_facets" (
	"licence_id" uuid NOT NULL,
	"option_id" uuid NOT NULL,
	CONSTRAINT "licence_facets_licence_id_option_id_pk" PRIMARY KEY("licence_id","option_id")
);
--> statement-breakpoint
CREATE TABLE "licence_seats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"licence_id" uuid NOT NULL,
	"holder_kind" text NOT NULL,
	"user_id" uuid,
	"item_id" uuid,
	"holder_name" text NOT NULL,
	"note" text,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_by" uuid NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"release_note" text,
	CONSTRAINT "licence_seats_kind_ck" CHECK ("licence_seats"."holder_kind" in ('user','person','item')),
	CONSTRAINT "licence_seats_holder_ck" CHECK (("licence_seats"."holder_kind" = 'user') = ("licence_seats"."user_id" is not null) and ("licence_seats"."holder_kind" = 'item') = ("licence_seats"."item_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "licences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "licences_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"lab_id" uuid NOT NULL,
	"name" text NOT NULL,
	"publisher" text,
	"licence_key" text,
	"seats" integer NOT NULL,
	"start_date" date,
	"expiry_date" date,
	"purchase_reference" text,
	"cost_minor" bigint,
	"currency" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licences_seats_ck" CHECK ("licences"."seats" >= 1),
	CONSTRAINT "licences_dates_ck" CHECK ("licences"."expiry_date" is null or "licences"."start_date" is null or "licences"."expiry_date" >= "licences"."start_date"),
	CONSTRAINT "licences_cost_ck" CHECK (("licences"."cost_minor" is null) = ("licences"."currency" is null) and ("licences"."cost_minor" is null or "licences"."cost_minor" >= 0))
);
--> statement-breakpoint
ALTER TABLE "licence_facets" ADD CONSTRAINT "licence_facets_licence_id_licences_id_fk" FOREIGN KEY ("licence_id") REFERENCES "public"."licences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licence_facets" ADD CONSTRAINT "licence_facets_option_id_ref_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licence_seats" ADD CONSTRAINT "licence_seats_licence_id_licences_id_fk" FOREIGN KEY ("licence_id") REFERENCES "public"."licences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licence_seats" ADD CONSTRAINT "licence_seats_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licence_seats" ADD CONSTRAINT "licence_seats_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licence_seats" ADD CONSTRAINT "licence_seats_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licence_seats" ADD CONSTRAINT "licence_seats_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "licence_seats_licence_idx" ON "licence_seats" USING btree ("licence_id","released_at");--> statement-breakpoint
CREATE INDEX "licence_seats_item_idx" ON "licence_seats" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "licences_lab_idx" ON "licences" USING btree ("lab_id");
--> statement-breakpoint
-- The same person or the same piece of equipment holds at most one seat of a licence at a time.
CREATE UNIQUE INDEX licence_seats_user_uq ON licence_seats (licence_id, user_id) WHERE released_at IS NULL AND user_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX licence_seats_item_uq ON licence_seats (licence_id, item_id) WHERE released_at IS NULL AND item_id IS NOT NULL;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON licences TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON licence_facets TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON licence_seats TO labreport_app;
--> statement-breakpoint
-- A seat row can only be closed: who held it and since when is never rewritten.
GRANT UPDATE (released_at, released_by, release_note) ON licence_seats TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER licences_touch BEFORE UPDATE ON licences FOR EACH ROW EXECUTE FUNCTION lr_touch_row();