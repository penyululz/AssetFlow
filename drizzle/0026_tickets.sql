CREATE TABLE "email_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"href" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "email_outbox_status_ck" CHECK ("email_outbox"."status" in ('queued','sent','failed'))
);
--> statement-breakpoint
CREATE TABLE "ticket_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"comment_id" uuid,
	"file_id" uuid NOT NULL,
	"internal" boolean DEFAULT false NOT NULL,
	"added_by" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"internal" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb,
	"note" text,
	"internal" boolean DEFAULT false NOT NULL,
	"actor_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"issue_id" uuid,
	"work_order_id" uuid,
	"added_by" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_links_one_ck" CHECK (("ticket_links"."issue_id" is null) <> ("ticket_links"."work_order_id" is null))
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "tickets_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"subject" text NOT NULL,
	"description" text NOT NULL,
	"requester_id" uuid NOT NULL,
	"contact_name" text,
	"category_id" uuid NOT NULL,
	"priority_id" uuid NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"assignee_id" uuid,
	"lab_id" uuid,
	"item_id" uuid,
	"due_date" date,
	"waiting_reason" text,
	"resolution" text,
	"closed_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_status_ck" CHECK ("tickets"."status" in ('new','triaged','in_progress','waiting','resolved','closed'))
);
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_role_ck";--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_comment_id_ticket_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."ticket_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_attachments" ADD CONSTRAINT "ticket_attachments_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_comments" ADD CONSTRAINT "ticket_comments_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_comments" ADD CONSTRAINT "ticket_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_category_id_ref_options_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_priority_id_ref_options_id_fk" FOREIGN KEY ("priority_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_outbox_event_uq" ON "email_outbox" USING btree ("user_id","event_key");--> statement-breakpoint
CREATE INDEX "email_outbox_status_idx" ON "email_outbox" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "ticket_attachments_ticket_idx" ON "ticket_attachments" USING btree ("ticket_id","added_at");--> statement-breakpoint
CREATE INDEX "ticket_attachments_file_idx" ON "ticket_attachments" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "ticket_comments_ticket_idx" ON "ticket_comments" USING btree ("ticket_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ticket_events_ticket_idx" ON "ticket_events" USING btree ("ticket_id","id");--> statement-breakpoint
CREATE INDEX "ticket_links_ticket_idx" ON "ticket_links" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "ticket_links_issue_idx" ON "ticket_links" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "ticket_links_work_idx" ON "ticket_links" USING btree ("work_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_number_uq" ON "tickets" USING btree ("number");--> statement-breakpoint
CREATE INDEX "tickets_requester_idx" ON "tickets" USING btree ("requester_id","last_activity_at");--> statement-breakpoint
CREATE INDEX "tickets_queue_idx" ON "tickets" USING btree ("status","last_activity_at");--> statement-breakpoint
CREATE INDEX "tickets_assignee_idx" ON "tickets" USING btree ("assignee_id","status");--> statement-breakpoint
CREATE INDEX "tickets_lab_idx" ON "tickets" USING btree ("lab_id","status");--> statement-breakpoint
CREATE INDEX "tickets_item_idx" ON "tickets" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "tickets_due_idx" ON "tickets" USING btree ("due_date");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_ck" CHECK ("users"."role" in ('administrator','technician','approver','requester'));
--> statement-breakpoint
-- What the generator cannot know: what the application may do to each table, and what never changes once written.
GRANT SELECT, INSERT, UPDATE ON tickets TO labreport_app;
--> statement-breakpoint
-- The version counts changes to the ticket itself. A reply or a note only moves last_activity_at, which is left
-- out here on purpose: someone's comment must never make another person's edit of the ticket look out of date.
CREATE TRIGGER tickets_touch BEFORE UPDATE OF subject, description, contact_name, category_id, priority_id, status, assignee_id, lab_id, item_id, due_date, waiting_reason, resolution, closed_reason
  ON tickets FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
-- The conversation, the files, the links to work and the history of a ticket are only ever added to.
GRANT SELECT, INSERT ON ticket_comments, ticket_attachments, ticket_links, ticket_events TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER ticket_comments_append_only BEFORE UPDATE OR DELETE ON ticket_comments FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
CREATE TRIGGER ticket_attachments_append_only BEFORE UPDATE OR DELETE ON ticket_attachments FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
CREATE TRIGGER ticket_links_append_only BEFORE UPDATE OR DELETE ON ticket_links FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
CREATE TRIGGER ticket_events_append_only BEFORE UPDATE OR DELETE ON ticket_events FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
-- The same issue or work order is linked to a ticket once.
CREATE UNIQUE INDEX ticket_links_issue_uq ON ticket_links (ticket_id, issue_id) WHERE issue_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX ticket_links_work_uq ON ticket_links (ticket_id, work_order_id) WHERE work_order_id IS NOT NULL;
--> statement-breakpoint
-- A file is attached once. Two saves naming the same file at the same moment cannot both keep it.
CREATE UNIQUE INDEX ticket_attachments_file_uq ON ticket_attachments (file_id);
--> statement-breakpoint
-- Tickets that are still someone's to deal with: what the support queues read.
CREATE INDEX tickets_open_idx ON tickets (last_activity_at DESC, id) WHERE status <> 'closed';
--> statement-breakpoint
GRANT SELECT, INSERT ON email_outbox TO labreport_app;
--> statement-breakpoint
-- Sending changes only whether and when a message went, never who it is for or what it says.
GRANT UPDATE (status, attempts, last_error, sent_at) ON email_outbox TO labreport_app;
--> statement-breakpoint
-- Ticket categories are a list like any other: renamed, added to and archived under Reference data.
INSERT INTO ref_fields (key, label, description, selection, stored_on, sort_order)
VALUES ('ticket_category', 'Ticket categories', 'What a ticket is about. Used to sort requests into queues.', 'single', 'ticket', 900)
ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint
INSERT INTO ref_options (field, seed_key, label, sort_order) VALUES
  ('ticket_category', 'ticket_category.hardware', 'Hardware', 0),
  ('ticket_category', 'ticket_category.software', 'Software', 1),
  ('ticket_category', 'ticket_category.network', 'Network', 2),
  ('ticket_category', 'ticket_category.access', 'Access', 3),
  ('ticket_category', 'ticket_category.maintenance', 'Maintenance', 4),
  ('ticket_category', 'ticket_category.other', 'Other', 5)
ON CONFLICT (seed_key) DO NOTHING;
