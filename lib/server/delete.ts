import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { conflict, notFound, validation } from "./errors";
import { partsGuard, placesGuard } from "./guards";

/**
 * Deleting an archived thing for good (owner's decision, 14 December 2026). Archive comes first; Delete then
 * removes the thing with its own history. The removal itself is done by the protected lr_delete_* database
 * functions (migration 0030), the only route by which history rows can be removed. This module says what a
 * delete would remove, refuses when something else still depends on the thing, and records who deleted what.
 */

export const DELETE_KINDS = ["item", "lab", "place", "licence", "customField", "ref", "person"] as const;
export type DeleteKind = (typeof DELETE_KINDS)[number];

export type DeletePlan = {
  kind: DeleteKind;
  id: string;
  label: string;
  /** What goes with it, only the kinds of record there are any of. */
  removes: { what: string; count: number }[];
  /** Why it cannot be deleted now, in words for the person; null when it can. */
  refusal: string | null;
};

export const NOT_ARCHIVED_TEXT = "Archive it first. Only archived things can be deleted.";
/** A person is made inactive, not archived. */
export const NOT_INACTIVE_TEXT = "Make them inactive first. Only inactive people can be deleted.";
const notArchivedText = (kind: DeleteKind) => (kind === "person" ? NOT_INACTIVE_TEXT : NOT_ARCHIVED_TEXT);

const FUNCTIONS: Record<DeleteKind, string> = {
  item: "lr_delete_item",
  lab: "lr_delete_lab",
  place: "lr_delete_place",
  licence: "lr_delete_licence",
  customField: "lr_delete_custom_field",
  ref: "lr_delete_ref",
  person: "lr_delete_person",
};
const AUDIT_ENTITY: Record<DeleteKind, string> = { item: "item", lab: "lab", place: "place", licence: "licence", customField: "custom_field", ref: "reference", person: "person" };

type Target = { id: string; label: string; version: number; archived: boolean; labId: string | null; seedKey: string | null };

async function findTarget(tx: Tx, kind: DeleteKind, id: string, lock: boolean): Promise<Target | null> {
  const forUpdate = lock ? sql`for update of t` : sql``;
  const query = {
    item: sql`select t.id, t.tag || ' ' || n.name as label, t.version, t.archived_at is not null as archived, t.lab_id as "labId", null as "seedKey"
              from items t join item_names n on n.id = t.name_id where t.id = ${id} ${forUpdate}`,
    lab: sql`select t.id, t.code || ' – ' || t.name as label, t.version, t.archived_at is not null as archived, t.id as "labId", null as "seedKey"
             from labs t where t.id = ${id} ${forUpdate}`,
    place: sql`select t.id, t.name as label, t.version, t.archived_at is not null as archived, t.lab_id as "labId", null as "seedKey"
               from places t where t.id = ${id} ${forUpdate}`,
    licence: sql`select t.id, t.name as label, t.version, t.archived_at is not null as archived, t.lab_id as "labId", null as "seedKey"
                 from licences t where t.id = ${id} ${forUpdate}`,
    customField: sql`select t.id, t.label, t.version, t.archived_at is not null as archived, null as "labId", null as "seedKey"
                     from custom_fields t where t.id = ${id} ${forUpdate}`,
    ref: sql`select t.id, t.label, t.version, t.archived_at is not null as archived, null as "labId", t.seed_key as "seedKey"
             from ref_options t where t.id = ${id} ${forUpdate}`,
    // An inactive person counts as archived: made inactive first, then deleted if never in charge.
    person: sql`select t.id, t.name as label, t.version, not t.active as archived, null as "labId", null as "seedKey"
                from people t where t.id = ${id} ${forUpdate}`,
  }[kind];
  return rows<Target>(await tx.execute(query))[0] ?? null;
}

const counted = async (tx: Tx, query: ReturnType<typeof sql>) => rows<Record<string, number>>(await tx.execute(query))[0]!;
const amount = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const listed = (pairs: [string, number][]) => pairs.filter(([, count]) => count > 0).map(([what, count]) => ({ what, count }));

/** What deleting would remove, and the first reason it cannot be deleted now. */
async function planFor(tx: Tx, kind: DeleteKind, target: Target): Promise<Pick<DeletePlan, "removes" | "refusal">> {
  const id = target.id;
  const notArchived = target.archived ? null : notArchivedText(kind);
  switch (kind) {
    case "item": {
      const c = await counted(tx, sql`select
        (select count(*)::int from observations where item_id = ${id}) as observations,
        (select count(*)::int from assessments where item_id = ${id}) as assessments,
        (select count(*)::int from issues where item_id = ${id}) as issues,
        (select count(*)::int from work_orders where item_id = ${id}) as "workOrders",
        (select count(*)::int from maintenance_schedules where item_id = ${id}) as schedules,
        (select count(*)::int from service_events e join work_orders w on w.id = e.work_order_id where w.item_id = ${id}) +
        (select count(*)::int from repair_evidence e join work_orders w on w.id = e.work_order_id where w.item_id = ${id} and e.kind='repair') as service,
        (select count(*)::int from transfers where item_id = ${id}) + (select count(*)::int from transfer_lines where item_id = ${id}) as transfers,
        (select count(*)::int from checkouts where item_id = ${id}) as checkouts,
        (select count(*)::int from stock_movements where item_id = ${id}) as stock,
        (select count(*)::int from item_attachments where item_id = ${id}) as attachments`);
      return {
        removes: listed([
          ["inspection results", c.observations!], ["assessments", c.assessments!], ["issues", c.issues!], ["work orders", c.workOrders!],
          ["maintenance schedules", c.schedules!], ["repair and service entries", c.service!],
          ["transfers", c.transfers!], ["checkouts", c.checkouts!], ["stock movements", c.stock!], ["photos and documents", c.attachments!],
        ]),
        refusal: notArchived,
      };
    }
    case "place": {
      const c = await counted(tx, sql`select
        (select count(*)::int from items where place_id = ${id}) as items,
        (select count(*)::int from places where parent_id = ${id}) as inside`);
      const refusal =
        c.items! > 0
          ? `${amount(c.items!, "item is", "items are")} recorded as kept here, archived ones included. Move or delete ${c.items === 1 ? "it" : "them"} first.`
          : c.inside! > 0
            ? `${amount(c.inside!, "place is", "places are")} inside this one. Delete ${c.inside === 1 ? "it" : "them"} first.`
            : null;
      // A place an audit names is kept, like a person named in an item's history: the audit's record must still say where.
      const named = rows<{ number: number }>(await tx.execute(sql`
        select min(a.number)::int as number from audits a
         where a.id in (select audit_id from audit_places where place_id = ${id} union select audit_id from audit_lines where place_id = ${id})`))[0]?.number;
      const audited = named == null ? null : `This place is named in audit AU-${String(named).padStart(5, "0")}, so it is kept. It can stay archived.`;
      return { removes: [], refusal: notArchived ?? refusal ?? audited };
    }
    case "lab": {
      const c = await counted(tx, sql`select
        (select count(*)::int from items where lab_id = ${id}) as items,
        (select count(*)::int from places where lab_id = ${id}) as places,
        (select count(*)::int from licences where lab_id = ${id}) as licences,
        (select count(*)::int from purchase_requests where lab_id = ${id}) as purchases,
        (select count(*)::int from transfers where from_lab_id = ${id} or to_lab_id = ${id})
          + (select count(*)::int from transfer_orders where from_lab_id = ${id} or to_lab_id = ${id})
          + (select count(*)::int from item_state_history where lab_id = ${id})
          + (select count(*)::int from issue_events where lab_id = ${id})
          + (select count(*)::int from work_order_events where lab_id = ${id}) as moved,
        (select count(*)::int from inspections where lab_id = ${id}) as inspections,
        (select count(*)::int from report_revisions r join inspections i on i.id = r.inspection_id where i.lab_id = ${id}) as reports,
        (select count(*)::int from checklist_templates where lab_id = ${id}) as checklists`);
      // A place an audit names is kept (see "place" above), so the site is kept too: say so, rather than send the user to delete it.
      const audited = c.places! > 0
        ? rows<{ number: number | null }>(await tx.execute(sql`
            select min(a.number)::int as number from audits a
             where a.id in (select ap.audit_id from audit_places ap join places p on p.id = ap.place_id where p.lab_id = ${id}
                            union select l.audit_id from audit_lines l join places p on p.id = l.place_id where p.lab_id = ${id})`))[0]?.number ?? null
        : null;
      const places = `This site still has ${amount(c.places!, "place", "places")}, archived ones included.`;
      const refusal =
        c.items! > 0 ? `This site still has ${amount(c.items!, "item", "items")}, archived ones included. Delete ${c.items === 1 ? "it" : "them"} first.`
        : c.places! > 0 && audited !== null ? `${places} A place named in audit AU-${String(audited).padStart(5, "0")} is kept, so this site is kept too. It can stay archived.`
        : c.places! > 0 ? `${places} Delete ${c.places === 1 ? "it" : "them"} first.`
        : c.licences! > 0 ? `This site still has ${amount(c.licences!, "licence", "licences")}, archived ones included. Delete ${c.licences === 1 ? "it" : "them"} first.`
        : c.purchases! > 0 ? `${amount(c.purchases!, "purchase request belongs", "purchase requests belong")} to this site. They are kept, so this site cannot be deleted.`
        : c.moved! > 0 ? `${amount(c.moved!, "record belongs", "records belong")} to items that moved to other sites, such as transfers. Those items keep their history, so this site cannot be deleted.`
        : null;
      return {
        removes: listed([["weekly inspections", c.inspections!], ["submitted weekly reports", c.reports!], ["checklists", c.checklists!]]),
        refusal: notArchived ?? refusal,
      };
    }
    case "licence": {
      const c = await counted(tx, sql`select (select count(*)::int from licence_seats where licence_id = ${id}) as seats`);
      return { removes: listed([["seat assignments", c.seats!]]), refusal: notArchived };
    }
    case "customField": {
      const c = await counted(tx, sql`select (select count(*)::int from items where custom ? ${id}) as answers`);
      return { removes: listed([["answers on items", c.answers!]]), refusal: notArchived };
    }
    case "person": {
      // Spec decision 2: never in charge of any item (archived ones included), and not named by any change of person in charge.
      const c = await counted(tx, sql`select
        (select count(*)::int from items where person_id = ${id}) as items,
        (select count(*)::int from audit_events where action = 'item.person' and (detail->>'from' = ${id} or detail->>'to' = ${id})) as changes`);
      const refusal = c.items! > 0 || c.changes! > 0 ? "This person was in charge of an item, so they are kept in its history. Make them inactive instead." : null;
      return { removes: [], refusal: notArchived ?? refusal };
    }
    case "ref": {
      // A built-in value would be put back by the reference seed at the next start, so it can only be archived.
      if (target.seedKey) return { removes: [], refusal: notArchived ?? "This is one of AssetFlow's built-in values. It can be archived but not deleted." };
      const c = await counted(tx, sql`select
        (select count(*)::int from items where product_type_id = ${id}) as items,
        (select count(*)::int from places where type_id = ${id}) as places,
        (select count(*)::int from custom_fields where scope_id = ${id}) as fields,
        (select count(*)::int from ref_options where parent_id = ${id}) as children,
        (select count(*)::int from work_orders where priority_id = ${id} or status_id = ${id})
          + (select count(*)::int from work_order_events where from_status_id = ${id} or to_status_id = ${id})
          + (select count(*)::int from maintenance_schedules where priority_id = ${id})
          + (select count(*)::int from work_order_actions where option_id = ${id}) as work,
        (select count(*)::int from assessments where recommendation_id = ${id})
          + (select count(*)::int from assessment_groups where functional_condition_id = ${id} or physical_condition_id = ${id})
          + (select count(*)::int from assessment_findings where option_id = ${id}) as assessments,
        (select count(*)::int from issue_type_links where option_id = ${id}) as issues,
        (select count(*)::int from licence_facets where option_id = ${id}) as licences`);
      const uses: [number, string, string][] = [
        [c.items!, "item", "items"], [c.places!, "place", "places"], [c.fields!, "custom field", "custom fields"], [c.children!, "value under it", "values under it"],
        [c.work!, "work order record", "work order records"], [c.assessments!, "assessment record", "assessment records"],
        [c.issues!, "issue", "issues"], [c.licences!, "licence", "licences"],
      ];
      const used = uses.find(([count]) => count > 0);
      return { removes: [], refusal: notArchived ?? (used ? `Used by ${amount(used[0], used[1], used[2])}. Change ${used[0] === 1 ? "it" : "them"} first.` : null) };
    }
  }
}

/** What deleting a thing would remove, and whether it can be deleted now. Changes nothing. */
export async function deletePlan(tx: Tx, actor: Actor, kind: DeleteKind, id: string): Promise<DeletePlan> {
  const target = await findTarget(tx, kind, id, false);
  if (!target) throw notFound("That record no longer exists. Reload the page.");
  return { kind, id, label: target.label, ...(await planFor(tx, kind, target)) };
}

const deleteShape = z.object({
  id: z.uuid("That record no longer exists."),
  expectedVersion: z.number("The page is out of date. Reload and try again.").int().optional(),
});
export type DeleteInput = z.infer<typeof deleteShape>;
export function parseDelete(payload: unknown): DeleteInput {
  const parsed = deleteShape.safeParse(payload);
  if (!parsed.success) throw validation(parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
  return parsed.data;
}

/** The delete write for one kind: `item.delete`, `lab.delete` and so on. */
export const runDelete =
  (kind: DeleteKind) =>
  async (tx: Tx, actor: Actor, input: DeleteInput): Promise<{ deleted: { kind: DeleteKind; id: string; label: string } }> => {
    // The same tree locks as the moves that could race with it, taken before any row lock.
    if (kind === "item") await partsGuard(tx);
    if (kind === "place" || kind === "lab") await placesGuard(tx);
    const target = await findTarget(tx, kind, input.id, true);
    if (!target) throw notFound("That record no longer exists. Reload the page.");
    if (input.expectedVersion !== undefined && target.version !== input.expectedVersion) {
      throw conflict("VERSION_CONFLICT", "Someone else changed this since the page was loaded. Review it again before deleting.");
    }
    if (!target.archived) throw conflict("NOT_ARCHIVED", notArchivedText(kind));
    const plan = await planFor(tx, kind, target);
    if (plan.refusal) throw conflict("DELETE_REFUSED", plan.refusal);
    await tx.execute(sql`select ${sql.raw(FUNCTIONS[kind])}(${input.id}::uuid)`);
    // One entry says who deleted what; earlier entries about it are kept.
    const detail = { label: target.label, removed: Object.fromEntries(plan.removes.map((entry) => [entry.what, entry.count])) };
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, ${`${kind}.delete`}, ${AUDIT_ENTITY[kind]}, ${input.id}, ${target.labId}, ${JSON.stringify(detail)}::jsonb)`);
    return { deleted: { kind, id: input.id, label: target.label } };
  };
