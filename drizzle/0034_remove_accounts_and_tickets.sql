-- Accounts and tickets were removed on 15 Dec 2026 at the owner's request: AssetFlow is one local workspace on one
-- computer, with no sign-in, sessions, roles or site assignments, and no tickets. The owner decided that existing ticket
-- records are deleted, not kept: the tickets with their comments, history, attachments and links to issues and work
-- orders, the file records of those attachments (the bytes on disk are shared by content and stay where they are),
-- the notifications that would open a ticket page, and the list of ticket categories. Copies made before the
-- upgrade still hold them. The issues and work
-- orders a ticket was linked to stay. Former staff accounts stay in users without their sign-in details, so the records
-- they made still show their names. The audit trail keeps its old "ticket.*" entries as they were.
-- Children go first, so nothing else has to be dropped with them.
DROP TABLE "ticket_links";--> statement-breakpoint
DROP TABLE "ticket_attachments";--> statement-breakpoint
DROP TABLE "ticket_comments";--> statement-breakpoint
DROP TABLE "ticket_events";--> statement-breakpoint
DROP TABLE "tickets";--> statement-breakpoint
DROP TABLE "sessions";--> statement-breakpoint
DROP TABLE "login_attempts";--> statement-breakpoint
DROP TABLE "lab_assignments";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_role_ck";--> statement-breakpoint
DROP INDEX "users_login_lower_uq";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "login";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "password_hash";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "must_change_password";--> statement-breakpoint
-- File records are history, so their guard stands aside only for the owner with lr.purging on, as in 0030. They can
-- go only now that ticket_attachments, which pointed at them, is gone. Nothing else could hold a ticket's file.
DO $$
BEGIN
  PERFORM set_config('lr.purging', 'on', true);
  DELETE FROM files WHERE purpose = 'ticket';
  PERFORM set_config('lr.purging', 'off', true);
END $$;
--> statement-breakpoint
DELETE FROM notifications WHERE href LIKE '/tickets%';
--> statement-breakpoint
-- Ticket categories (0026) were a reference list that only tickets used; every other record checks that a choice comes
-- from its own list. Without this it would still show under Reference data. Choices someone added to it go too.
DELETE FROM ref_options WHERE field = 'ticket_category';
--> statement-breakpoint
DELETE FROM ref_fields WHERE key = 'ticket_category';
--> statement-breakpoint
-- The delete functions of 0030 named tables that are gone, and PL/pgSQL finds that out only when one runs. These are
-- the 0030 bodies without those lines. An item's records that are not its own (purchase requests, other items'
-- transfer lines) lose the link instead. Submitted weekly reports keep it as filed.
CREATE OR REPLACE FUNCTION lr_delete_item(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  lab uuid;
  orders uuid[];
BEGIN
  SELECT lab_id INTO lab FROM items WHERE id = target AND archived_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not archived: %', target; END IF;
  PERFORM set_config('lr.purging', 'on', true);

  UPDATE purchase_requests SET item_id = NULL WHERE item_id = target;
  UPDATE purchase_requests SET issue_id = NULL WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
  UPDATE purchase_requests SET work_order_id = NULL WHERE work_order_id IN (SELECT id FROM work_orders WHERE item_id = target);
  UPDATE checklist_responses SET issue_id = NULL WHERE issue_id IN (SELECT id FROM issues WHERE item_id = target);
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
-- A site with no items and no places left. Its own records go with it: inspections and their reports,
-- its checklists, background work and tag counters. Files keep their rows (other records may show them)
-- and lose the link to the site.
CREATE OR REPLACE FUNCTION lr_delete_lab(target uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
  DELETE FROM labs WHERE id = target;
  INSERT INTO changes (entity, entity_id, lab_id) VALUES ('lab', target::text, target);
  PERFORM set_config('lr.purging', 'off', true);
END $$;
--> statement-breakpoint
-- As in 0030: only the application may run them, and they run with the owner's rights.
REVOKE ALL ON FUNCTION lr_delete_item(uuid), lr_delete_lab(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lr_delete_item(uuid), lr_delete_lab(uuid) TO labreport_app;
