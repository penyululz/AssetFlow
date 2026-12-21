-- 3.4 Stage 2: every audit row written inside a save records its session and the way in. Each save sets these
-- settings for its own transaction only (lib/server/mutations.ts). Older rows and rows written without them stay null.
ALTER TABLE "audit_events" ALTER COLUMN "session_id" SET DEFAULT nullif(current_setting('assetflow.session_id', true), '')::uuid;--> statement-breakpoint
ALTER TABLE "audit_events" ALTER COLUMN "ingress" SET DEFAULT nullif(current_setting('assetflow.ingress', true), '');
