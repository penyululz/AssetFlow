CREATE TABLE "maintenance_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"priority_id" uuid NOT NULL,
	"requires_test" boolean NOT NULL,
	"next_due" date NOT NULL,
	"anchor_day" integer NOT NULL,
	"repeat_unit" text NOT NULL,
	"repeat_every" integer NOT NULL,
	"remind_days" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_interval" CHECK (repeat_unit in ('once','day','week','month','year') and repeat_every between 1 and 365 and anchor_day between 1 and 31 and remind_days between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "service_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "service_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"work_order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"note" text NOT NULL,
	"labour_minor" bigint DEFAULT 0 NOT NULL,
	"parts_minor" bigint DEFAULT 0 NOT NULL,
	"currency" text,
	"actor_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "service_kind" CHECK (kind in ('start','pass','fail','return','cost')),
	CONSTRAINT "service_cost" CHECK ((kind = 'cost' and currency is not null and currency ~ '^[A-Z]{3}$' and labour_minor >= 0 and parts_minor >= 0 and (labour_minor > 0 or parts_minor > 0))
    or (kind <> 'cost' and currency is null and labour_minor = 0 and parts_minor = 0))
);
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "schedule_id" uuid;--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "downtime_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "test_passed" boolean;--> statement-breakpoint
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_priority_id_ref_options_id_fk" FOREIGN KEY ("priority_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_events" ADD CONSTRAINT "service_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "maintenance_item_idx" ON "maintenance_schedules" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "maintenance_due_idx" ON "maintenance_schedules" USING btree ("next_due") WHERE active;--> statement-breakpoint
CREATE INDEX "service_order_idx" ON "service_events" USING btree ("work_order_id","id");--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_schedule_id_maintenance_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."maintenance_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_occurrence_uq" ON "work_orders" USING btree ("schedule_id","due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_downtime_uq" ON "work_orders" USING btree ("item_id") WHERE downtime_since is not null;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_order_due" CHECK (schedule_id is null or due_date is not null);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON maintenance_schedules TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON service_events TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER maintenance_touch BEFORE UPDATE ON maintenance_schedules FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE TRIGGER service_append_only BEFORE UPDATE OR DELETE ON service_events FOR EACH ROW EXECUTE FUNCTION lr_append_only();
