-- Phase 2 (current condition): a weekly result remembers which unit-count revision (items.pool_revision) it described,
-- so a later recount can mark it stale. Results recorded before this have a null pool_revision, which is treated as
-- matching; only the check that their units are not more than the item's quantity guards them.
-- A checkout can keep the reason it was handed out although the item's current condition is not working.
ALTER TABLE "checkouts" ADD COLUMN "condition_reason" text;--> statement-breakpoint
ALTER TABLE "observations" ADD COLUMN "pool_revision" integer;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_condition_reason_ck" CHECK ("checkouts"."condition_reason" is null or char_length("checkouts"."condition_reason") between 1 and 500);