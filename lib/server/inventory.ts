import { customValues, type CustomValue } from "./custom-fields";
import { TERMINAL } from "@/lib/domain/work-status";
import { sql, type SQL } from "drizzle-orm";
import type { Kind } from "@/lib/domain/tags";
import { visibleLabs, seesAllSites } from "./access";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import { forbidden, notFound } from "./errors";
import { iso } from "./query-helpers";

/** One inventory row as every screen and every write result shows it. */
export type ItemRow = {
  id: string;
  tag: string;
  name: string;
  labId: string;
  labCode: string;
  labName: string;
  kind: Kind;
  tracking: "individual" | "group" | "stock";
  quantity: number;
  stockUnit: string | null;
  model: string | null;
  location: string | null;
  serial: string | null;
  productTypeId: string | null;
  /** Labels of the item's classification; null when not recorded. */
  productType: string | null;
  productCategory: string | null;
  productGroup: string | null;
  archived: boolean;
  /** active, retired, disposed, or lost (written off after it could not be found). */
  lifecycle: "active" | "retired" | "disposed" | "lost";
  /** Listed on a transfer that has been dispatched and not yet received. */
  inTransit: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  /**
   * The latest current assessment of the item, or null when it has never been assessed. Condition, issue
   * types and actions all come from this one assessment, never mixed from several.
   */
  assessment: {
    id: string;
    assessedAt: string;
    /** How many units the record held when it was assessed. Null for assessments made before that was kept. */
    assessedQuantity: number | null;
    /**
     * True while the record still holds the same pool of units that was assessed. False once its number of
     * units has changed (a split, a transfer of part of it, a recount): the assessment is then evidence about
     * a different set of units and cannot establish availability.
     */
    matchesPool: boolean;
    groups: { quantity: number; functional: string | null; functionalKey: string | null; physical: string | null }[];
    issueTypes: string[];
    actions: string[];
  } | null;
  /** Work orders on the item that are being worked on, under test or waiting for parts. One of the facts availability is derived from. */
  activeWork: number;
  /** Units in someone's hands right now. */
  checkedOut: number;
  /** The place in the lab where it is kept: its id, its path from the outermost place inwards, and whether that is storage. Null when not recorded. */
  place: { id: string; path: string; storage: boolean } | null;
  /** No fixed place: someone chose "Anywhere in the site". False when the place is simply not recorded. */
  wholeSite: boolean;
};

const itemColumns = sql`
  i.id, i.tag, n.name, i.lab_id as "labId", l.code as "labCode", l.name as "labName",
  i.kind, i.tracking, i.quantity, i.stock_unit as "stockUnit", i.model, i.location, i.serial,
  i.product_type_id as "productTypeId", pt.label as "productType", pc.label as "productCategory", pg.label as "productGroup",
  (i.archived_at is not null) as archived, i.lifecycle, (i.transit_order_id is not null) as "inTransit", i.version,
  ${iso(sql`i.created_at`)} as "createdAt", ${iso(sql`i.updated_at`)} as "updatedAt",
  case when la.id is null then null else jsonb_build_object(
    'id', la.id,
    'assessedQuantity', la.assessed_quantity,
    'matchesPool', (la.pool_revision is not null and la.pool_revision = i.pool_revision),
    'assessedAt', ${iso(sql`la.assessed_at`)},
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('quantity', g.quantity, 'functional', f.label, 'functionalKey', f.seed_key, 'physical', p.label) order by g.sort_order, g.id), '[]'::jsonb)
      from assessment_groups g left join ref_options f on f.id = g.functional_condition_id left join ref_options p on p.id = g.physical_condition_id where g.assessment_id = la.id),
    'issueTypes', (select coalesce(jsonb_agg(o.label order by o.sort_order), '[]'::jsonb) from assessment_findings x join ref_options o on o.id = x.option_id where x.assessment_id = la.id and o.field = 'issue_types'),
    'actions', (select coalesce(jsonb_agg(o.label order by o.sort_order), '[]'::jsonb) from assessment_findings x join ref_options o on o.id = x.option_id where x.assessment_id = la.id and o.field = 'required_actions')
  ) end as assessment,
  (select count(*)::int from work_orders w join ref_options st on st.id = w.status_id
    where w.item_id = i.id and st.seed_key in ('work_status.in_progress', 'work_status.under_testing', 'work_status.waiting_for_parts')) as "activeWork",
  (select coalesce(sum(c.quantity - c.returned_quantity), 0)::int from checkouts c where c.item_id = i.id and c.status = 'active') as "checkedOut",
  case when i.place_id is null then null else (
    with recursive up as (
      select id, name, parent_id, type_id, 1 as depth from places where id = i.place_id
      union all select p.id, p.name, p.parent_id, p.type_id, up.depth + 1 from places p join up on p.id = up.parent_id where up.depth < 32)
    select jsonb_build_object('id', i.place_id, 'path', string_agg(up.name, ' › ' order by up.depth desc), 'storage', coalesce(bool_or(t.seed_key = 'location_type.store_room'), false))
    from up left join ref_options t on t.id = up.type_id) end as place,
  i.whole_site as "wholeSite"`;
const latestAssessment = sql`left join lateral (
    -- the latest applicable assessment: assessment time, then when it was recorded, then id, so ties always fall the same way
    select a.id, a.assessed_at, a.assessed_quantity, a.pool_revision from assessments a where a.item_id = i.id and a.superseded_at is null
    order by a.assessed_at desc, a.created_at desc, a.id desc limit 1
  ) la on true`;
const itemJoins = sql`from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
  left join ref_options pt on pt.id = i.product_type_id left join ref_options pc on pc.id = pt.parent_id left join ref_options pg on pg.id = pc.parent_id
  ${latestAssessment}`;
/**
 * Just enough to filter, count and order a list. The latest assessment is looked up only when a filter asks
 * about it: looking it up for every item before keeping one page was most of the time a list took.
 */
const pickJoins = (withLatest: boolean) => sql`from items i join item_names n on n.id = i.name_id
  left join ref_options pt on pt.id = i.product_type_id left join ref_options pc on pc.id = pt.parent_id
  ${withLatest ? latestAssessment : sql``}`;

const terminalWork = sql.join(TERMINAL.map((key) => sql`${key}`), sql`, `);
/** An item needs maintenance while something about it is still open: the Maintenance page lists these. */
const needsMaintenance = sql`(
  exists (select 1 from issues s where s.item_id = i.id and s.status = 'open')
  or exists (select 1 from work_orders w left join ref_options st on st.id = w.status_id where w.item_id = i.id and (st.seed_key is null or st.seed_key not in (${terminalWork})))
  or exists (select 1 from assessment_groups g join ref_options f on f.id = g.functional_condition_id where g.assessment_id = la.id and f.seed_key = 'functional_condition.not_working'))`;

export async function getItemRow(tx: Tx, id: string): Promise<ItemRow | null> {
  return rows<ItemRow>(await tx.execute(sql`select ${itemColumns} ${itemJoins} where i.id = ${id}`))[0] ?? null;
}

export const SORTS = ["newest", "tag", "name", "updated"] as const;
export type Sort = (typeof SORTS)[number];

export type InventoryQuery = {
  labId?: string;
  q?: string;
  kind?: Kind;
  sort?: Sort;
  /** Classification filters: any of the listed IDs matches (OR); different filters must all match (AND). "none" matches items with no classification. */
  productGroups?: string[];
  productCategories?: string[];
  productTypes?: string[];
  /**
   * Assessment filters. Each matches against the item's latest assessment only, the same one for every
   * filter, so "Working" and "Damaged" can never be matched from two different assessments.
   * In `conditions`, "none" matches items that have never been assessed.
   */
  /** Only items kept in this place (not in places inside it). */
  placeId?: string;
  conditions?: string[];
  physicalConditions?: string[];
  issueTypes?: string[];
  actions?: string[];
  /** Include archived items (they are marked). */
  archived?: boolean;
  /** Only items that need maintenance: an open issue, a work order not finished or cancelled, or a unit not working in the latest assessment. */
  needsMaintenance?: boolean;
  cursor?: string;
  limit?: number;
};
export type InventoryPage = { items: ItemRow[]; nextCursor: string | null; total: number; changeCursor: number };

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const ORDER: Record<Sort, SQL> = {
  newest: sql`i.created_at desc, i.id desc`,
  // Natural order for tags: L2-E-002 before L2-E-010, and E-9 before E-10.
  tag: sql`regexp_replace(lower(i.tag), '[0-9]+$', '') asc, coalesce(nullif(substring(i.tag from '[0-9]+$'), ''), '0')::numeric asc, i.id asc`,
  name: sql`lower(n.name) asc, lower(i.tag) asc, i.id asc`,
  updated: sql`i.updated_at desc, i.id desc`,
};

/** One page of inventory, limited to labs the user may see. */
export async function listInventory(db: Db, actor: Actor, query: InventoryQuery): Promise<InventoryPage> {
  const labs = await visibleLabs(db, actor);
  const labIds = labs.map((lab) => lab.id);
  if (query.labId && !labIds.includes(query.labId)) {
    throw forbidden("You are not assigned to that site.", "NOT_ASSIGNED");
  }
  const changeCursor = Number(rows<{ c: string }>(await db.execute(sql`select coalesce(max(id), 0) as c from changes`))[0]?.c ?? 0);
  const scope = query.labId ? [query.labId] : labIds;
  if (scope.length === 0) return { items: [], nextCursor: null, total: 0, changeCursor };

  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const offset = Math.max(0, Number.parseInt(query.cursor ?? "0", 10) || 0);
  const filters: SQL[] = [sql`i.lab_id in (${sql.join(scope.map((id) => sql`${id}::uuid`), sql`, `)})`];
  if (!query.archived) filters.push(sql`i.archived_at is null and i.lifecycle = 'active'`);
  if (query.kind) filters.push(sql`i.kind = ${query.kind}`);
  if (query.placeId) filters.push(sql`i.place_id = ${query.placeId}`);
  if (query.needsMaintenance) filters.push(needsMaintenance);
  for (const [list, column] of [[query.productTypes, sql`i.product_type_id`], [query.productCategories, sql`pt.parent_id`], [query.productGroups, sql`pc.parent_id`]] as const) {
    if (!list?.length) continue;
    const ids = list.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    const any: SQL[] = [];
    if (ids.length) any.push(sql`${column} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    if (list.includes("none")) any.push(sql`i.product_type_id is null`);
    filters.push(any.length ? sql`(${sql.join(any, sql` or `)})` : sql`false`);
  }
  const uuidsOf = (list: string[]) => sql`(${sql.join(list.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => sql`${id}::uuid`), sql`, `)})`;
  const some = (list?: string[]) => (list ?? []).some((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (query.conditions?.length) {
    const any: SQL[] = [];
    if (some(query.conditions)) any.push(sql`exists (select 1 from assessment_groups g where g.assessment_id = la.id and g.functional_condition_id in ${uuidsOf(query.conditions)})`);
    if (query.conditions.includes("none")) any.push(sql`(la.id is null and i.kind <> 'supply')`);
    filters.push(any.length ? sql`(${sql.join(any, sql` or `)})` : sql`false`);
  }
  if (query.physicalConditions?.length) {
    filters.push(some(query.physicalConditions) ? sql`exists (select 1 from assessment_groups g where g.assessment_id = la.id and g.physical_condition_id in ${uuidsOf(query.physicalConditions)})` : sql`false`);
  }
  for (const list of [query.issueTypes, query.actions]) {
    if (!list?.length) continue;
    filters.push(some(list) ? sql`exists (select 1 from assessment_findings x where x.assessment_id = la.id and x.option_id in ${uuidsOf(list)})` : sql`false`);
  }
  const q = query.q?.trim();
  if (q) {
    const pattern = likePattern(q);
    if (q.length >= 3) {
      // One lookup per field, so each uses its own search index (migration 0031). Joined by "or" in a single
      // lookup, the database judges five index reads dearer than reading every item, and reads every item.
      const field = (column: string) => sql`select s.id from items s where ${sql.raw(`s.${column}`)} ilike ${pattern}`;
      filters.push(sql`i.id in (
        ${sql.join(["tag", "serial", "model", "ip_address", "anydesk_id"].map(field), sql` union all `)}
        union all select s.id from items s where s.name_id in (select m.id from item_names m where m.name ilike ${pattern}))`);
    } else {
      // The search indexes work on three letters at a time, so one or two letters are looked for in one pass.
      filters.push(sql`(n.name ilike ${pattern} or i.tag ilike ${pattern} or i.serial ilike ${pattern}
        or i.model ilike ${pattern} or i.ip_address ilike ${pattern} or i.anydesk_id ilike ${pattern})`);
    }
  }
  const where = sql.join(filters, sql` and `);
  const withLatest = Boolean(
    query.needsMaintenance || query.conditions?.length || query.physicalConditions?.length || query.issueTypes?.length || query.actions?.length,
  );
  const order = ORDER[query.sort ?? "newest"];
  const total = Number(rows<{ n: string }>(await db.execute(sql`select count(*) as n ${pickJoins(withLatest)} where ${where}`))[0]?.n ?? 0);
  // The page is chosen first, by id, and only its rows get their full details.
  const items = rows<ItemRow>(
    await db.execute(sql`
      select ${itemColumns} ${itemJoins}
      where i.id in (select i.id ${pickJoins(withLatest)} where ${where} order by ${order} limit ${limit} offset ${offset})
      order by ${order}`),
  );
  const nextCursor = offset + items.length < total ? String(offset + items.length) : null;
  return { items, nextCursor, total, changeCursor };
}

/** Active shared names matching what is being typed (case- and space-insensitive). */
export async function suggestNames(db: Db, typed: string): Promise<string[]> {
  const pattern = likePattern(typed.trim().replace(/\s+/g, " ").toLowerCase());
  const found = rows<{ name: string }>(
    await db.execute(sql`
      select name from item_names
      where archived_at is null and normalized like ${pattern}
      order by (normalized like ${pattern.slice(1)}) desc, name limit 12`),
  );
  return found.map((row) => row.name);
}

/** Names this user saved most recently, offered as one-tap choices. */
export async function recentNames(db: Db, actor: Actor): Promise<string[]> {
  const found = rows<{ name: string }>(
    await db.execute(sql`
      select n.name from items i join item_names n on n.id = i.name_id
      where i.created_by = ${actor.id} and n.archived_at is null
      group by n.name order by max(i.created_at) desc limit 6`),
  );
  return found.map((row) => row.name);
}

export type ItemDetail = ItemRow & {
  purchaseDate: string | null;
  notes: string | null;
  teachingUse: string | null;
  coreRole: string | null;
  ipAddress: string | null;
  anydeskId: string | null;
  specs: Record<string, string> | null;
  /** Answers to custom fields as stored, keyed by field ID (for the edit form). */
  custom: Record<string, string> | null;
  /** The answers to the fields that apply to it now, with their labels (for showing). */
  customValues: CustomValue[];
  retireReason: string | null;
  createdBy: string;
  history: { at: string; action: string; actor: string; detail: Record<string, unknown> | null }[];
};

/** Throws unless the user may see this lab's records. */
export async function requireLabRead(tx: Tx, actor: Actor, labId: string): Promise<void> {
  if (seesAllSites(actor)) return;
  const assigned = rows(await tx.execute(sql`select 1 from lab_assignments where user_id = ${actor.id} and lab_id = ${labId}`));
  if (assigned.length === 0) throw forbidden("You are not assigned to that site.", "NOT_ASSIGNED");
}

export async function getItemDetail(db: Db, actor: Actor, id: string): Promise<ItemDetail> {
  const found = rows<Omit<ItemDetail, "history" | "customValues">>(
    await db.execute(sql`
      select ${itemColumns}, to_char(i.purchase_date, 'YYYY-MM-DD') as "purchaseDate", i.notes, i.teaching_use as "teachingUse",
        i.core_role as "coreRole", i.ip_address as "ipAddress", i.anydesk_id as "anydeskId", i.specs, i.custom, i.retire_reason as "retireReason", u.name as "createdBy"
      ${itemJoins} join users u on u.id = i.created_by where i.id = ${id}`),
  )[0];
  if (!found) throw notFound("That item no longer exists.");
  await requireLabRead(db, actor, found.labId);
  const history = rows<ItemDetail["history"][number]>(
    await db.execute(sql`
      select ${iso(sql`e.at`)} as at, e.action, coalesce(u.name, 'System') as actor, e.detail
      from audit_events e left join users u on u.id = e.actor_id
      where e.entity = 'item' and e.entity_id = ${id} order by e.id desc limit 100`),
  );
  return { ...found, customValues: await customValues(db, found.productTypeId, found.custom), history };
}

export type Duplicate = { field: "serial" | "ipAddress" | "anydeskId"; id: string | null; tag: string; name: string; labName: string };

/**
 * Items that already use this serial, IP address or AnyDesk ID. A hint, never a block:
 * two records may legitimately share a value while one is being corrected.
 */
export async function findDuplicates(
  db: Db,
  actor: Actor,
  input: { serial?: string; ipAddress?: string; anydeskId?: string; excludeId?: string },
): Promise<Duplicate[]> {
  const visible = new Set((await visibleLabs(db, actor)).map((lab) => lab.id));
  const squash = (value?: string) => (value ?? "").toLowerCase().replace(/\s+/g, "");
  const checks: [Duplicate["field"], SQL, string][] = [
    ["serial", sql`regexp_replace(lower(i.serial), '[[:space:]]', '', 'g')`, squash(input.serial)],
    ["ipAddress", sql`regexp_replace(lower(i.ip_address), '[[:space:]]', '', 'g')`, squash(input.ipAddress)],
    ["anydeskId", sql`regexp_replace(lower(i.anydesk_id), '[[:space:]]', '', 'g')`, squash(input.anydeskId)],
  ];
  const exclude = /^[0-9a-f-]{36}$/i.test(input.excludeId ?? "") ? sql`and i.id <> ${input.excludeId}::uuid` : sql``;
  const hits: Duplicate[] = [];
  for (const [field, column, value] of checks) {
    if (!value) continue;
    const found = rows<{ id: string; tag: string; name: string; labName: string; labId: string }>(
      await db.execute(sql`
        select i.id, i.tag, n.name, l.name as "labName", i.lab_id as "labId" ${itemJoins}
        where i.archived_at is null and ${column} = ${value} ${exclude} order by i.created_at limit 1`),
    )[0];
    if (found) hits.push({ field, id: visible.has(found.labId) ? found.id : null, tag: found.tag, name: found.name, labName: found.labName });
  }
  return hits;
}
