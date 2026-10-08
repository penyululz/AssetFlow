CREATE TABLE "purchase_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_by" uuid NOT NULL,
	"note" text,
	"added_to_stock" boolean DEFAULT false NOT NULL,
	CONSTRAINT "purchase_receipts_quantity_ck" CHECK ("purchase_receipts"."quantity" >= 1)
);
--> statement-breakpoint
CREATE TABLE "purchase_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "purchase_requests_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"lab_id" uuid NOT NULL,
	"description" text NOT NULL,
	"item_id" uuid,
	"quantity" integer NOT NULL,
	"unit" text,
	"reason" text,
	"issue_id" uuid,
	"work_order_id" uuid,
	"needed_by" date,
	"requester_id" uuid NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"approved_quantity" integer,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"owner_id" uuid,
	"supplier" text,
	"order_reference" text,
	"ordered_at" timestamp with time zone,
	"expected_date" date,
	"unit_cost_minor" bigint,
	"currency" text,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"close_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requests_status_ck" CHECK ("purchase_requests"."status" in ('requested','approved','rejected','ordered','partly_received','received','cancelled')),
	CONSTRAINT "purchase_requests_quantity_ck" CHECK ("purchase_requests"."quantity" >= 1 and "purchase_requests"."received_quantity" >= 0 and ("purchase_requests"."approved_quantity" is null or ("purchase_requests"."approved_quantity" >= 1 and "purchase_requests"."approved_quantity" <= "purchase_requests"."quantity" and "purchase_requests"."received_quantity" <= "purchase_requests"."approved_quantity"))),
	CONSTRAINT "purchase_requests_cost_ck" CHECK (("purchase_requests"."unit_cost_minor" is null) = ("purchase_requests"."currency" is null) and ("purchase_requests"."unit_cost_minor" is null or "purchase_requests"."unit_cost_minor" >= 0))
);
--> statement-breakpoint
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_request_id_purchase_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."purchase_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_receipts_request_idx" ON "purchase_receipts" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "purchase_requests_lab_idx" ON "purchase_requests" USING btree ("lab_id","status");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON purchase_requests TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON purchase_receipts TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER purchase_requests_touch BEFORE UPDATE ON purchase_requests FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE TRIGGER purchase_receipts_append_only BEFORE UPDATE OR DELETE ON purchase_receipts FOR EACH ROW EXECUTE FUNCTION lr_append_only();