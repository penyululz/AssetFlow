CREATE TABLE "checkout_request_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "checkout_request_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"request_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"note" text,
	"reserved_from" date,
	"reserved_until" date,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "checkout_requests" DROP CONSTRAINT "checkout_requests_status_ck";--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD COLUMN "wanted_from" date;--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD COLUMN "wanted_until" date;--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD COLUMN "reserved_from" date;--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD COLUMN "reserved_until" date;--> statement-breakpoint
ALTER TABLE "checkout_request_events" ADD CONSTRAINT "checkout_request_events_request_id_checkout_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."checkout_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_request_events" ADD CONSTRAINT "checkout_request_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkout_request_events_idx" ON "checkout_request_events" USING btree ("request_id","id");--> statement-breakpoint
CREATE INDEX "checkout_requests_reserved_idx" ON "checkout_requests" USING btree ("item_id","reserved_from","reserved_until");--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_wanted_ck" CHECK (("checkout_requests"."wanted_from" is null) = ("checkout_requests"."wanted_until" is null) and ("checkout_requests"."wanted_until" is null or "checkout_requests"."wanted_until" >= "checkout_requests"."wanted_from"));--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_reserved_ck" CHECK (("checkout_requests"."reserved_from" is null) = ("checkout_requests"."reserved_until" is null) and ("checkout_requests"."reserved_until" is null or "checkout_requests"."reserved_until" >= "checkout_requests"."reserved_from") and ("checkout_requests"."status" <> 'reserved' or "checkout_requests"."reserved_from" is not null));--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_status_ck" CHECK ("checkout_requests"."status" in ('pending','reserved','partly_fulfilled','fulfilled','cancelled'));--> statement-breakpoint
GRANT SELECT, INSERT ON checkout_request_events TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER request_events_append_only BEFORE UPDATE OR DELETE ON checkout_request_events
FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
-- Earlier requests start their history with what is known: who asked, and how each one ended.
INSERT INTO checkout_request_events (request_id, from_status, to_status, actor_id, at)
SELECT id, null, 'pending', requester_id, created_at FROM checkout_requests ORDER BY number;
--> statement-breakpoint
INSERT INTO checkout_request_events (request_id, from_status, to_status, actor_id, note, at)
SELECT id, 'pending', status, coalesce(closed_by, requester_id), close_note, updated_at FROM checkout_requests WHERE status <> 'pending' ORDER BY number;
