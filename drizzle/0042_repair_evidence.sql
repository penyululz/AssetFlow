CREATE TABLE "repair_evidence" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_evidence_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"work_order_id" uuid NOT NULL,
	"cycle" integer NOT NULL,
	"lab_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"kind" text NOT NULL,
	"note" text NOT NULL,
	"part" text,
	"minutes" integer,
	"checks" text[],
	"condition" text,
	"service_event_id" bigint,
	CONSTRAINT "evidence_valid" CHECK (cycle > 0 and length(trim(note)) between 1 and 990 and
    ((kind = 'repair' and minutes is not null and minutes between 1 and 10080 and service_event_id is null and checks is null and condition is null)
    or (kind in ('pass','fail') and service_event_id is not null and part is null and minutes is null and checks is not null
      and condition is not null and ((kind='pass' and condition='working') or (kind='fail' and condition='faulty')))))
);
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "repair_cycle" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_evidence" ADD CONSTRAINT "repair_evidence_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_evidence" ADD CONSTRAINT "repair_evidence_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_evidence" ADD CONSTRAINT "repair_evidence_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_evidence" ADD CONSTRAINT "repair_evidence_service_event_id_service_events_id_fk" FOREIGN KEY ("service_event_id") REFERENCES "public"."service_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repair_cycle_idx" ON "repair_evidence" USING btree ("work_order_id","cycle","id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_test_idx" ON "repair_evidence" USING btree ("service_event_id");
--> statement-breakpoint
GRANT SELECT, INSERT ON repair_evidence TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER repair_append_only BEFORE UPDATE OR DELETE ON repair_evidence
FOR EACH ROW EXECUTE FUNCTION lr_append_only();
