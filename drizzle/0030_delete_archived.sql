-- Deleting an archived thing for good (owner's decision, 14 December 2026).
-- History rows stay protected: the guards below stand aside only when the table's owner is the one
-- deleting and the transaction-local flag lr.purging is on. Only the lr_delete_* functions do both:
-- they run as the owner (SECURITY DEFINER) and set the flag. The application's own account has no
-- permission to delete history and is not the owner, so a normal save is refused exactly as before.
CREATE FUNCTION lr_purging(rel oid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('lr.purging', true), '') = 'on'
     AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = rel)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lr_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF lr_purging(TG_RELID) THEN RETURN COALESCE(NEW, OLD); END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lr_assessment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF lr_purging(TG_RELID) THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'assessments are never deleted'; END IF;
  IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at') THEN
    RAISE EXCEPTION 'an assessment revision can only be marked as superseded, once';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lr_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF lr_purging(TG_RELID) THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'report revisions cannot be deleted'; END IF;
  IF NEW.snapshot IS DISTINCT FROM OLD.snapshot OR NEW.revision <> OLD.revision OR NEW.inspection_id <> OLD.inspection_id
     OR NEW.submitted_by <> OLD.submitted_by OR NEW.submitted_at <> OLD.submitted_at THEN
    RAISE EXCEPTION 'a submitted report revision cannot be changed';
  END IF;
  IF OLD.decision IS NOT NULL THEN RAISE EXCEPTION 'this revision has already been reviewed'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- An item and everything recorded on it. Records that are not its own (tickets, purchase requests,
-- other items' transfer lines) lose the link instead. Submitted weekly reports keep it as filed.
CREATE FUNCTION lr_delete_item(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  lab uuid;
  orders uuid[];
BEGIN
  SELECT lab_id INTO lab FROM items WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  PERFORM set_config('lr.purging', 'on', true);

  DELETE FROM ticket_links
   WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target)
      OR work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  UPDATE purchase_requests SET item_id = NULL WHERE item_id = target;
  UPDATE purchase_requests SET issue_id = NULL WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE purchase_requests SET work_order_id = NULL WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  UPDATE checklist_responses SET issue_id = NULL WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE tickets SET item_id = NULL WHERE item_id = target;
  UPDATE items SET split_from_item_id = NULL WHERE split_from_item_id = target;
  UPDATE work_orders SET issue_id = NULL WHERE item_id <> target AND issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE work_orders SET assessment_id = NULL WHERE item_id <> target AND assessment_id IN (SELECT id FROM assessments WHERE item_id = target);

  DELETE FROM work_order_actions WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  DELETE FROM work_order_events WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  DELETE FROM work_orders WHERE item_id = target;
  DELETE FROM issue_events WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  DELETE FROM issue_type_links WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  DELETE FROM issues WHERE item_id = target;

  DELETE FROM assessment_attachments WHERE assessment_id IN (SELECT id FROM assessments WHERE item_id = target);
  DELETE FROM assessment_findings WHERE assessment_id IN (SELECT id FROM assessments WHERE item_id = target);
  DELETE FROM assessment_groups WHERE assessment_id IN (SELECT id FROM assessments WHERE item_id = target);
  DELETE FROM assessments WHERE item_id = target;

  DELETE FROM checkout_returns WHERE checkout_id IN (SELECT id FROM checkouts WHERE item_id = target);
  DELETE FROM checkouts WHERE item_id = target;
  DELETE FROM checkout_requests WHERE item_id = target;

  -- A transfer order can hold other items too: only this item's lines go, and the order only if none are left.
  SELECT array_agg(DISTINCT order_id) INTO orders FROM transfer_lines WHERE item_id = target;
  DELETE FROM transfer_resolutions WHERE line_id IN (SELECT id FROM transfer_lines WHERE item_id = target);
  DELETE FROM transfer_lines WHERE item_id = target;
  UPDATE transfer_lines SET received_item_id = NULL WHERE received_item_id = target;
  DELETE FROM transfer_resolutions WHERE order_id = ANY (coalesce(orders, '{}'))
     AND NOT EXISTS (SELECT 1 FROM transfer_lines l WHERE l.order_id = transfer_resolutions.order_id);
  DELETE FROM transfer_orders WHERE id = ANY (coalesce(orders, '{}'))
     AND NOT EXISTS (SELECT 1 FROM transfer_lines l WHERE l.order_id = transfer_orders.id);
  DELETE FROM transfers WHERE item_id = target;

  DELETE FROM stock_movements WHERE item_id = target;
  DELETE FROM observations WHERE item_id = target;
  DELETE FROM licence_seats WHERE item_id = target;
  DELETE FROM item_tags WHERE item_id = target;
  DELETE FROM item_state_history WHERE item_id = target;
  DELETE FROM items WHERE id = target;
  -- Other open screens learn that it is gone at their next check for changes.
  INSERT INTO changes (entity, entity_id, lab_id) VALUES ('item', target::text, lab);
  PERFORM set_config('lr.purging', 'off', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION lr_delete_place(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM places WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  DELETE FROM places WHERE id = target;
END $$;
--> statement-breakpoint
-- A site with no items and no places left. Its own records go with it: inspections and their reports,
-- its checklists, background work, tag counters and staff assignments. Files keep their rows (other
-- records may show them) and lose the link to the site.
CREATE FUNCTION lr_delete_lab(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM labs WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  PERFORM set_config('lr.purging', 'on', true);
  DELETE FROM checklist_responses
   WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target)
      OR template_id IN (SELECT id FROM checklist_templates WHERE lab_id = target);
  DELETE FROM observations WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target);
  UPDATE assessments SET inspection_id = NULL WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target);
  DELETE FROM report_revisions WHERE inspection_id IN (SELECT id FROM inspections WHERE lab_id = target);
  DELETE FROM inspections WHERE lab_id = target;
  DELETE FROM checklist_templates WHERE lab_id = target;
  DELETE FROM jobs WHERE lab_id = target;
  UPDATE files SET lab_id = NULL WHERE lab_id = target;
  DELETE FROM tag_counters WHERE lab_id = target;
  DELETE FROM lab_assignments WHERE lab_id = target;
  DELETE FROM labs WHERE id = target;
  INSERT INTO changes (entity, entity_id, lab_id) VALUES ('lab', target::text, target);
  PERFORM set_config('lr.purging', 'off', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION lr_delete_licence(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM licences WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  DELETE FROM licence_seats WHERE licence_id = target;
  DELETE FROM licence_facets WHERE licence_id = target;
  DELETE FROM licences WHERE id = target;
END $$;
--> statement-breakpoint
-- A custom field and the answers stored on items under it; their other answers stay.
CREATE FUNCTION lr_delete_custom_field(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM custom_fields WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  UPDATE items SET custom = custom - target::text WHERE custom ? target::text;
  DELETE FROM custom_fields WHERE id = target;
END $$;
--> statement-breakpoint
-- A reference value nothing uses (the application checks that first and says where it is used).
CREATE FUNCTION lr_delete_ref(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM ref_options WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  DELETE FROM ref_options WHERE id = target;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lr_delete_item(uuid), lr_delete_place(uuid), lr_delete_lab(uuid), lr_delete_licence(uuid), lr_delete_custom_field(uuid), lr_delete_ref(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lr_delete_item(uuid), lr_delete_place(uuid), lr_delete_lab(uuid), lr_delete_licence(uuid), lr_delete_custom_field(uuid), lr_delete_ref(uuid) TO labreport_app;
