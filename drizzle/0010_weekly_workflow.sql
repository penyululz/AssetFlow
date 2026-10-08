CREATE TABLE "checklist_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"result" text NOT NULL,
	"note" text,
	"issue_id" uuid,
	"checked_by" uuid NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklist_responses_result_ck" CHECK ("checklist_responses"."result" in ('pass','fail','na'))
);
--> statement-breakpoint
CREATE TABLE "checklist_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"lab_id" uuid,
	"version" integer NOT NULL,
	"items" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inspection_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"submitted_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decision" text,
	"reviewer_id" uuid,
	"reviewed_at" timestamp with time zone,
	"comment" text,
	CONSTRAINT "report_revisions_decision_ck" CHECK ("report_revisions"."decision" is null or "report_revisions"."decision" in ('approved','returned'))
);
--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "no_incidents_declared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "checklist_template_id" uuid;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "submitted_by" uuid;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checklist_responses" ADD CONSTRAINT "checklist_responses_inspection_id_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_responses" ADD CONSTRAINT "checklist_responses_template_id_checklist_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."checklist_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_responses" ADD CONSTRAINT "checklist_responses_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_responses" ADD CONSTRAINT "checklist_responses_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD CONSTRAINT "report_revisions_inspection_id_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD CONSTRAINT "report_revisions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD CONSTRAINT "report_revisions_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checklist_responses_item_uq" ON "checklist_responses" USING btree ("inspection_id","item_key");--> statement-breakpoint
CREATE INDEX "checklist_templates_lab_idx" ON "checklist_templates" USING btree ("lab_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "report_revisions_uq" ON "report_revisions" USING btree ("inspection_id","revision");--> statement-breakpoint
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON checklist_templates, checklist_responses, report_revisions TO labreport_app;
--> statement-breakpoint
-- A stored revision's content can never change; only the reviewer's decision is filled in afterwards, once.
CREATE FUNCTION lr_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'report revisions cannot be deleted'; END IF;
  IF NEW.snapshot IS DISTINCT FROM OLD.snapshot OR NEW.revision <> OLD.revision OR NEW.inspection_id <> OLD.inspection_id
     OR NEW.submitted_by <> OLD.submitted_by OR NEW.submitted_at <> OLD.submitted_at THEN
    RAISE EXCEPTION 'a submitted report revision cannot be changed';
  END IF;
  IF OLD.decision IS NOT NULL THEN RAISE EXCEPTION 'this revision has already been reviewed'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER report_revisions_guard BEFORE UPDATE OR DELETE ON report_revisions FOR EACH ROW EXECUTE FUNCTION lr_revision_guard();
