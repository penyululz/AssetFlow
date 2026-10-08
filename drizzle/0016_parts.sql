ALTER TABLE "items" ADD COLUMN "parent_id" uuid;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_parent_id_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_parent_ck" CHECK (parent_id IS NULL OR parent_id <> id);
--> statement-breakpoint
CREATE INDEX "items_parent_idx" ON "items" USING btree ("parent_id") WHERE parent_id IS NOT NULL;
--> statement-breakpoint
-- Whatever moves an item to another lab moves everything fitted in it too, in the same transaction.
CREATE FUNCTION lr_parts_follow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lab_id IS DISTINCT FROM OLD.lab_id THEN
    UPDATE items SET lab_id = NEW.lab_id WHERE parent_id = NEW.id AND lab_id IS DISTINCT FROM NEW.lab_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_parts_follow AFTER UPDATE OF lab_id ON items FOR EACH ROW EXECUTE FUNCTION lr_parts_follow();