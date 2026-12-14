-- Inventory search finds text anywhere in a name, tag, serial, model, IP address or AnyDesk ID ("%text%").
-- Without these indexes every search reads every item; trigram indexes (pg_trgm, part of PostgreSQL and
-- shipped with the program) let it read only the items that can match. Measured with 100,000 items before
-- adding them: about 0.35 s a search. Searches of one or two characters still read everything, as before.
-- pg_trgm is a trusted extension, so the database owner may enable it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_tag_trgm" ON "items" USING gin ("tag" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_serial_trgm" ON "items" USING gin ("serial" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_model_trgm" ON "items" USING gin ("model" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_ip_address_trgm" ON "items" USING gin ("ip_address" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_anydesk_id_trgm" ON "items" USING gin ("anydesk_id" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_names_name_trgm" ON "item_names" USING gin ("name" gin_trgm_ops);
