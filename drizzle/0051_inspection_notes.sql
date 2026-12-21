ALTER TABLE "inspections" ADD COLUMN "inspection_notes" text;--> statement-breakpoint
ALTER TABLE "inspections" ADD COLUMN "notes_version" integer DEFAULT 0 NOT NULL;