-- Restricted application role and triggers.
-- Migrations run as the owner role. The application connects as "labreport_app",
-- which may read and write rows but can never change the schema.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'labreport_app') THEN
    RAISE EXCEPTION 'Role labreport_app must exist before migrations run';
  END IF;
END $$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM labreport_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO labreport_app;
--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA public TO labreport_app;
--> statement-breakpoint
GRANT INSERT ON organisation, users, sessions, login_attempts, labs, lab_assignments, item_names, items, tag_counters, mutation_requests, audit_events, changes TO labreport_app;
--> statement-breakpoint
GRANT UPDATE ON organisation, users, sessions, labs, item_names, items, tag_counters, mutation_requests TO labreport_app;
--> statement-breakpoint
GRANT DELETE ON lab_assignments TO labreport_app;
--> statement-breakpoint
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO labreport_app;
--> statement-breakpoint
CREATE FUNCTION lr_touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_touch BEFORE UPDATE ON items FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE TRIGGER labs_touch BEFORE UPDATE ON labs FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION lr_touch_row();
--> statement-breakpoint
CREATE FUNCTION lr_record_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'items' THEN
    INSERT INTO changes (entity, entity_id, lab_id) VALUES ('item', NEW.id::text, NEW.lab_id);
  ELSIF TG_TABLE_NAME = 'labs' THEN
    INSERT INTO changes (entity, entity_id, lab_id) VALUES ('lab', NEW.id::text, NEW.id);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_change AFTER INSERT OR UPDATE ON items FOR EACH ROW EXECUTE FUNCTION lr_record_change();
--> statement-breakpoint
CREATE TRIGGER labs_change AFTER INSERT OR UPDATE ON labs FOR EACH ROW EXECUTE FUNCTION lr_record_change();
--> statement-breakpoint
CREATE FUNCTION lr_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION lr_append_only();
--> statement-breakpoint
CREATE TRIGGER changes_append_only BEFORE UPDATE OR DELETE ON changes FOR EACH ROW EXECUTE FUNCTION lr_append_only();
