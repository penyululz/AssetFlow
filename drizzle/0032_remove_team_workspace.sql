-- The team workspace was removed on 14 Dec 2026 at the owner's request: linking this computer to a hosted
-- workspace, pairing other computers, ticket sync and the email queue of a hosted workspace. These tables
-- served only that, and nothing writes to them any more. Pairings go first, since they point at devices.
-- The audit trail keeps its old "device.*" entries as they were.
DROP TABLE IF EXISTS "device_pairings";--> statement-breakpoint
DROP TABLE IF EXISTS "devices";--> statement-breakpoint
DROP TABLE IF EXISTS "email_outbox";--> statement-breakpoint
DELETE FROM settings WHERE key = 'syncGeneration';
