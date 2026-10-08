CREATE TABLE "assessment_findings" (
	"assessment_id" uuid NOT NULL,
	"option_id" uuid NOT NULL,
	"evidence" text,
	CONSTRAINT "assessment_findings_assessment_id_option_id_pk" PRIMARY KEY("assessment_id","option_id"),
	CONSTRAINT "assessment_findings_evidence_ck" CHECK ("assessment_findings"."evidence" is null or "assessment_findings"."evidence" in ('suspected','confirmed'))
);
--> statement-breakpoint
CREATE TABLE "assessment_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assessment_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"functional_condition_id" uuid,
	"physical_condition_id" uuid,
	"note" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "assessment_groups_quantity_ck" CHECK ("assessment_groups"."quantity" >= 1)
);
--> statement-breakpoint
CREATE TABLE "assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"item_id" uuid NOT NULL,
	"inspection_id" uuid,
	"assessed_at" timestamp with time zone NOT NULL,
	"assessor_id" uuid NOT NULL,
	"scope" text,
	"notes" text,
	"recommendation_id" uuid,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"amend_reason" text,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessments_revision_ck" CHECK ("assessments"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "assessment_id" uuid;--> statement-breakpoint
ALTER TABLE "assessment_findings" ADD CONSTRAINT "assessment_findings_assessment_id_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."assessments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_findings" ADD CONSTRAINT "assessment_findings_option_id_ref_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_groups" ADD CONSTRAINT "assessment_groups_assessment_id_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."assessments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_groups" ADD CONSTRAINT "assessment_groups_functional_condition_id_ref_options_id_fk" FOREIGN KEY ("functional_condition_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_groups" ADD CONSTRAINT "assessment_groups_physical_condition_id_ref_options_id_fk" FOREIGN KEY ("physical_condition_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_inspection_id_inspections_id_fk" FOREIGN KEY ("inspection_id") REFERENCES "public"."inspections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_assessor_id_users_id_fk" FOREIGN KEY ("assessor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_recommendation_id_ref_options_id_fk" FOREIGN KEY ("recommendation_id") REFERENCES "public"."ref_options"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assessment_groups_assessment_idx" ON "assessment_groups" USING btree ("assessment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "assessments_chain_revision_uq" ON "assessments" USING btree ("chain_id","revision");--> statement-breakpoint
CREATE INDEX "assessments_item_idx" ON "assessments" USING btree ("item_id","assessed_at");
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_assessment_id_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."assessments"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE SEQUENCE assessments_number_seq;
--> statement-breakpoint
-- Only one revision of an assessment is current.
CREATE UNIQUE INDEX assessments_current_uq ON assessments (chain_id) WHERE superseded_at IS NULL;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE assessments_number_seq TO labreport_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON assessments, assessment_groups, assessment_findings TO labreport_app;
--> statement-breakpoint
-- The application may mark a revision as superseded and nothing else: what an assessment said is never rewritten.
GRANT UPDATE (superseded_at) ON assessments TO labreport_app;
--> statement-breakpoint
CREATE TRIGGER assessment_groups_append_only BEFORE UPDATE OR DELETE ON assessment_groups FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
CREATE TRIGGER assessment_findings_append_only BEFORE UPDATE OR DELETE ON assessment_findings FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
CREATE FUNCTION lr_assessment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'assessments are never deleted'; END IF;
  IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at') THEN
    RAISE EXCEPTION 'an assessment revision can only be marked as superseded, once';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER assessments_guard BEFORE UPDATE OR DELETE ON assessments FOR EACH ROW EXECUTE FUNCTION lr_assessment_guard();