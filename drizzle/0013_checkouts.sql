CREATE TABLE "checkout_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "checkout_requests_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"fulfilled_quantity" integer DEFAULT 0 NOT NULL,
	"requester_id" uuid NOT NULL,
	"purpose" text,
	"needed_by" date,
	"status" text DEFAULT 'pending' NOT NULL,
	"closed_by" uuid,
	"close_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkout_requests_status_ck" CHECK ("checkout_requests"."status" in ('pending','partly_fulfilled','fulfilled','cancelled')),
	CONSTRAINT "checkout_requests_quantity_ck" CHECK ("checkout_requests"."quantity" >= 1 and "checkout_requests"."fulfilled_quantity" >= 0 and "checkout_requests"."fulfilled_quantity" <= "checkout_requests"."quantity")
);
--> statement-breakpoint
CREATE TABLE "checkout_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"checkout_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"returned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_by" uuid NOT NULL,
	"note" text,
	"reason" text DEFAULT 'return' NOT NULL,
	CONSTRAINT "checkout_returns_quantity_ck" CHECK ("checkout_returns"."quantity" >= 1),
	CONSTRAINT "checkout_returns_reason_ck" CHECK ("checkout_returns"."reason" in ('return','declined','recovery'))
);
--> statement-breakpoint
CREATE TABLE "checkouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "checkouts_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"returned_quantity" integer DEFAULT 0 NOT NULL,
	"recipient_kind" text NOT NULL,
	"recipient_user_id" uuid,
	"recipient_name" text NOT NULL,
	"purpose" text,
	"due_date" date,
	"checked_out_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_out_by" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"closed_at" timestamp with time zone,
	"request_id" uuid,
	"acceptance" text DEFAULT 'not_required' NOT NULL,
	"acceptance_at" timestamp with time zone,
	"acceptance_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkouts_status_ck" CHECK ("checkouts"."status" in ('active','returned')),
	CONSTRAINT "checkouts_kind_ck" CHECK ("checkouts"."recipient_kind" in ('user','person','location')),
	CONSTRAINT "checkouts_user_ck" CHECK (("checkouts"."recipient_kind" = 'user') = ("checkouts"."recipient_user_id" is not null)),
	CONSTRAINT "checkouts_acceptance_ck" CHECK ("checkouts"."acceptance" in ('not_required','pending','accepted','declined','cancelled')),
	CONSTRAINT "checkouts_quantity_ck" CHECK ("checkouts"."quantity" >= 1 and "checkouts"."returned_quantity" >= 0 and "checkouts"."returned_quantity" <= "checkouts"."quantity")
);
--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_returns" ADD CONSTRAINT "checkout_returns_checkout_id_checkouts_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."checkouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_returns" ADD CONSTRAINT "checkout_returns_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_checked_out_by_users_id_fk" FOREIGN KEY ("checked_out_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_request_id_checkout_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."checkout_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkout_requests_item_idx" ON "checkout_requests" USING btree ("item_id","status");--> statement-breakpoint
CREATE INDEX "checkout_returns_checkout_idx" ON "checkout_returns" USING btree ("checkout_id");--> statement-breakpoint
CREATE INDEX "checkouts_item_idx" ON "checkouts" USING btree ("item_id","status");--> statement-breakpoint
CREATE INDEX "checkouts_recipient_idx" ON "checkouts" USING btree ("recipient_user_id","status");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON checkouts, checkout_requests TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON checkout_returns TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER checkouts_touch BEFORE UPDATE ON checkouts FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE TRIGGER checkout_requests_touch BEFORE UPDATE ON checkout_requests FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE TRIGGER checkout_returns_append_only BEFORE UPDATE OR DELETE ON checkout_returns FOR EACH ROW EXECUTE FUNCTION lr_append_only();