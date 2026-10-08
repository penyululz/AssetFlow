ALTER TABLE "checkout_returns" DROP CONSTRAINT "checkout_returns_reason_ck";--> statement-breakpoint
ALTER TABLE "issue_events" ALTER COLUMN "at" SET DEFAULT clock_timestamp();--> statement-breakpoint
ALTER TABLE "work_order_events" ALTER COLUMN "at" SET DEFAULT clock_timestamp();--> statement-breakpoint
ALTER TABLE "work_orders" ALTER COLUMN "created_at" SET DEFAULT clock_timestamp();--> statement-breakpoint
ALTER TABLE "checkout_returns" ADD CONSTRAINT "checkout_returns_reason_ck" CHECK ("checkout_returns"."reason" in ('return','declined','recovery','lost'));