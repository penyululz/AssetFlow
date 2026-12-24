import type { Warranty } from "../actions/acquisition";
import { listItemAttachments, type ItemAttachment } from "./item-attachments";
import { customValues, type CustomValue } from "./custom-fields";
import { reminder } from "../maintenance/maintenance";
import { TERMINAL } from "@/lib/domain/work-status";
import { sql, type SQL } from "drizzle-orm";
import type { Kind } from "@/lib/domain/tags";
import { activeLabs, inScope, type LabScope } from "../sites/labs";
import type { Actor } from "../auth";
import { rows, type Db, type Tx } from "../db";
import { forbidden, notFound, validation } from "../errors";
import { iso, likePattern } from "../query-helpers";
import { loanHold } from "../movements/reservations";
import { currentConditionJoin, currentHasGroup } from "./condition";
import type { CurrentCondition } from "@/lib/domain/condition";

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
  brand: string | null;
  model: string | null;
  /** The person in charge, or null. They stay named after they are made inactive. */
  person: { id: string; name: string; active: boolean } | null;
  /** The institution's own asset number; unique among live items. */
  assetNumber: string | null;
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
  /**
   * The current condition: the newer of the latest weekly result and the latest assessment (the assessment on a
   * tie), or null when neither exists. `assessment` above is kept as it was; this is what availability uses.
   */
  condition: CurrentCondition | null;
  /** Units in someone's hands right now. */
  checkedOut: number;
  /** The place in the lab where it is kept: its id, its path from the outermost place inwards, and whether that is storage. Null when not recorded. */
  place: { id: string; path: string; storage: boolean } | null;
  /** No fixed place: someone chose "Anywhere in the site". False when the place is simply not recorded. */
  wholeSite: boolean;
  /** The date an audit last verified it (YYYY-MM-DD), or null when it never has been. */
  lastVerifiedAt: string | null;
  warrantyEnd: string | null;
};

const itemColumns = sql`
  i.id, i.tag, n.name, i.lab_id as "labId", l.code as "labCode", l.name as "labName",
  i.kind, i.tracking, i.quantity, i.stock_unit as "stockUnit", i.brand, i.model, i.asset_number as "assetNumber", i.location, i.serial,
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
  case when cc.source is null then null else jsonb_build_object(
    'source', cc.source, 'at', ${iso(sql`cc.at`)}, 'label', cc.label, 'matchesPool', cc.matches_pool, 'groups', cc.groups, 'onLoanUnestablished', cc.on_loan
  ) end as condition,
  (select count(*)::int from work_orders w join ref_options st on st.id = w.status_id
    where w.item_id = i.id and (w.downtime_since is not null or st.seed_key in ('work_status.in_progress', 'work_status.under_testing', 'work_status.waiting_for_parts'))) as "activeWork",
  (select coalesce(sum(c.quantity - c.returned_quantity), 0)::int from checkouts c where c.item_id = i.id and c.status = 'active') as "checkedOut",
  case when i.place_id is null then null else (
    with recursive up as (
      select id, name, parent_id, type_id, 1 as depth from places where id = i.place_id
      union all select p.id, p.name, p.parent_id, p.type_id, up.depth + 1 from places p join up on p.id = up.parent_id where up.depth < 32)
    select jsonb_build_object('id', i.place_id, 'path', string_agg(up.name, ' › ' order by up.depth desc), 'storage', coalesce(bool_or(t.seed_key = 'location_type.store_room'), false))
    from up left join ref_options t on t.id = up.type_id) end as place,
  to_char(i.warranty_end, 'YYYY-MM-DD') as "warrantyEnd",
  i.whole_site as "wholeSite", to_char(i.last_verified_at, 'YYYY-MM-DD') as "lastVerifiedAt",
  (select jsonb_build_object('id', pe.id, 'name', pe.name, 'active', pe.active) from people pe where pe.id = i.person_id) as person`;
const latestAssessment = sql`left join lateral (
    -- the latest applicable assessment: assessment time, then when it was recorded, then id, so ties always fall the same way
    select a.id, a.assessed_at, a.assessed_quantity, a.pool_revision from assessments a where a.item_id = i.id and a.superseded_at is null
    order by a.assessed_at desc, a.created_at desc, a.id desc limit 1
  ) la on true`;
const itemJoins = sql`from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
  left join ref_options pt on pt.id = i.product_type_id left join ref_options pc on pc.id = pt.parent_id left join ref_options pg on pg.id = pc.parent_id
  ${latestAssessment}
  ${currentConditionJoin}`;
/**
 * Just enough to filter, count and order a list. The latest assessment is looked up only when a filter asks
 * about it: looking it up for every item before keeping one page was most of the time a list took.
 */
const pickJoins = (withLatest: boolean, withCurrent = false) => sql`from items i join item_names n on n.id = i.name_id
  left join ref_options pt on pt.id = i.product_type_id left join ref_options pc on pc.id = pt.parent_id
  ${withLatest ? latestAssessment : sql``}
  ${withCurrent ? currentConditionJoin : sql``}`;

const terminalWork = sql.join(TERMINAL.map((key) => sql`${key}`), sql`, `);
/** An item needs maintenance while something about it is still open: the Maintenance page lists these. */
const needsMaintenance = sql`(
  exists (select 1 from issues s where s.item_id = i.id and s.status = 'open')
  or exists (select 1 from maintenance_schedules s join labs l on l.id = i.lab_id where s.item_id = i.id and ${reminder})
  or exists (select 1 from work_orders w left join ref_options st on st.id = w.status_id where w.item_id = i.id and (w.downtime_since is not null or st.seed_key is null or st.seed_key not in (${terminalWork})))
  or ${currentHasGroup(["functional_condition.not_working", "functional_condition.partially_working", "functional_condition.intermittent"])})`;

/**
 * At least one unit can be handed out now: the rules of checkout.create (actions/checkouts.ts) as a filter, so a list
 * of what to lend offers nothing that would be refused. An item nobody has checked yet can go out, so it is offered.
 * Units set aside for a request depend on the dates of the loan, so they are left to the hand-out itself.
 */
const lendable = sql`(
  i.kind <> 'supply' and i.archived_at is null and i.lifecycle = 'active' and i.transit_order_id is null and i.parent_id is null
  and i.quantity
    - (select coalesce(sum(c.quantity - c.returned_quantity), 0) from checkouts c where c.item_id = i.id and c.status = 'active')
    - (select coalesce(sum((g->>'quantity')::int), 0) from jsonb_array_elements(cc.groups) g where cc.matches_pool and g->>'functionalKey' = 'functional_condition.not_working') >= 1
  and not exists (${loanHold(sql`i.id`)})
  and not (i.tracking = 'individual' and exists (select 1 from work_orders w join ref_options st on st.id = w.status_id
    where w.item_id = i.id and st.seed_key in ('work_status.in_progress', 'work_status.under_testing', 'work_status.waiting_for_parts'))))`;

export async function getItemRow(tx: Tx, id: string): Promise<ItemRow | null> {
  return rows<ItemRow>(await tx.execute(sql`select ${itemColumns} ${itemJoins} where i.id = ${id}`))[0] ?? null;
}

export const SORTS = ["newest", "tag", "name", "updated"] as const;
/** Explicit contract shared by hosted listings, profiles and saved replies. */
export function hostedItem(row: ItemRow) {
  const { id, tag, name, labId, labName, kind, brand, model, serial, assetNumber, location, quantity,
    tracking, lifecycle, archived, inTransit, activeWork, condition, checkedOut, version } = row;
  return { id, tag, name, labId, labName, kind, brand, model, serial, assetNumber, location, quantity,
    stockUnit: row.stockUnit, productTypeId:row.productTypeId, placePath:row.place?.path ?? (row as ItemRow & {placePath?:string|null}).placePath ?? null, placeId:row.place?.id ?? (row as ItemRow & {placeId?:string}).placeId ?? null, wholeSite:row.wholeSite,
    tracking, lifecycle, archived, inTransit, activeWork, condition, checkedOut, version, inStorage: row.place?.storage ?? (row as ItemRow & {inStorage?:boolean}).inStorage ?? false };
}

export type Sort = (typeof SORTS)[number];

import {deriveAvailability} from "@/lib/domain/availability";

export const equipmentGroups=["available","loan","repair","other"] as const;
type EquipmentGroup=typeof equipmentGroups[number];

/** Count active equipment records once. A partly lent group follows the same availability as its asset chip. */
export async function equipmentStatus(db:Db,allowed:LabScope,lab?:string){
  const scope=(await activeLabs(db,allowed)).filter(l=>!lab||l.id===lab).map(l=>l.id);
  const groups:Record<EquipmentGroup,string[]>={available:[],loan:[],repair:[],other:[]};
  if(!scope.length)return groups;
  // Project only availability facts. Never send the underlying item data in a totals response.
  const facts=rows<Pick<ItemRow,"id"|"lifecycle"|"inTransit"|"quantity"|"activeWork"|"checkedOut"|"place"|"condition">>(await db.execute(sql`
    select v.id,v.lifecycle,v."inTransit",v.quantity,v."activeWork",v."checkedOut",v.place,v.condition
    from (select ${itemColumns} ${itemJoins} where i.lab_id in (${sql.join(scope.map(id=>sql`${id}`),sql`,`)})
      and i.archived_at is null and i.lifecycle='active' and i.tracking<>'stock') v`));
  for(const f of facts){
    const {key}=deriveAvailability({...f,inStorage:f.place?.storage,matchesPool:f.condition?.matchesPool,groups:f.condition?.groups??null});
    const bucket=key==="available"?"available":key==="in_use"?"loan":key==="under_maintenance"||key==="out_of_service"?"repair":"other";
    groups[bucket].push(f.id);
  }
  return groups;
}

/** Two questions about what is known of an item's units today, asked by Home's attention links. */
export const STATES = ["not_working", "recount"] as const;

export type InventoryQuery = {
  bucket?:EquipmentGroup;
  publicSearch?: boolean;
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
  /** Only items in this person's charge; "none" matches items with no one in charge. */
  personId?: string | "none";
  /** Not verified by an audit since this long ago (calendar months in the app's time zone); items never verified match too. "never" matches only those. */
  verified?: "3m" | "6m" | "12m" | "never";
  warranty?: "soon" | "expired" | "none";
  conditions?: string[];
  physicalConditions?: string[];
  issueTypes?: string[];
  actions?: string[];
  /** Include archived items (they are marked). */
  archived?: boolean;
  archivedOnly?: boolean;
  equipmentOnly?: boolean;
  /** Only items that need maintenance: an open issue, a work order not finished or cancelled, or a unit not working, partly working or intermittent in the current condition (the newer of the weekly check and the latest assessment). */
  needsMaintenance?: boolean;
  /** Only what can be handed out now. */
  lendable?: boolean;
  /** `not_working`: a unit is not working in the current condition. `recount`: the number of units has changed since the latest assessment. */
  state?: (typeof STATES)[number];
  cursor?: string;
  limit?: number;
};
export type InventoryPage = { items: ItemRow[]; nextCursor: string | null; total: number; changeCursor: number };


const ORDER: Record<Sort, SQL> = {
  newest: sql`i.created_at desc, i.id desc`,
  // Natural order for tags: L2-E-002 before L2-E-010, and E-9 before E-10.
  tag: sql`regexp_replace(lower(i.tag), '[0-9]+$', '') asc, coalesce(nullif(substring(i.tag from '[0-9]+$'), ''), '0')::numeric asc, i.id asc`,
  name: sql`lower(n.name) asc, lower(i.tag) asc, i.id asc`,
  updated: sql`i.updated_at desc, i.id desc`,
};

/**
 * Which items a query is about, from sites still in use: the joins, the condition and the order that pick them.
 * Null when nothing can match, as when the site is outside the request's scope.
 */
async function pickItems(db: Db, query: InventoryQuery, allowed: LabScope): Promise<{ from: SQL; where: SQL; order: SQL } | null> {
  const labs = await activeLabs(db);
  const labIds = labs.map((lab) => lab.id).filter((id) => inScope(allowed, id));
  if (query.labId && inScope(allowed, query.labId) && !labIds.includes(query.labId)) {
    throw forbidden("That site is archived or no longer exists.", "SITE_ARCHIVED");
  }
  // A site outside the request's scope gives an empty page, as if it had nothing in it.
  const scope = query.labId ? (inScope(allowed, query.labId) ? [query.labId] : []) : labIds;
  if (scope.length === 0) return null;

  const filters: SQL[] = [sql`i.lab_id in (${sql.join(scope.map((id) => sql`${id}::uuid`), sql`, `)})`];
  if (query.archivedOnly) filters.push(sql`i.archived_at is not null`);
  else if (!query.archived) filters.push(sql`i.archived_at is null and i.lifecycle = 'active'`);
  if(query.equipmentOnly) filters.push(sql`i.tracking <> 'stock'`);
  if(query.bucket){
    const groups=await equipmentStatus(db,scope);
    const ids=groups[query.bucket];
    if(!ids.length)return null;
    filters.push(sql`i.id = any(${sql.param(ids)}::uuid[])`);
  }
  if (query.kind) filters.push(sql`i.kind = ${query.kind}`);
  if (query.placeId) filters.push(sql`i.place_id = ${query.placeId}`);
  if (query.personId === "none") filters.push(sql`i.person_id is null`);
  else if (query.personId) filters.push(/^[0-9a-f-]{36}$/i.test(query.personId) ? sql`i.person_id = ${query.personId}::uuid` : sql`false`);
  if (query.warranty) {
    const today = sql`(now() at time zone lr_time_zone())::date`;
    filters.push(sql`i.tracking <> 'stock'`);
    if (query.warranty === "soon") filters.push(sql`i.warranty_end between ${today} and ${today} + 30`);
    if (query.warranty === "expired") filters.push(sql`i.warranty_end < ${today}`);
    if (query.warranty === "none") filters.push(sql`i.warranty_end is null`);
  }
  if (query.verified === "never") filters.push(sql`i.last_verified_at is null`);
  else if (query.verified) {
    const months = Number.parseInt(query.verified, 10);
    filters.push(sql`(i.last_verified_at is null or i.last_verified_at < ((now() at time zone lr_time_zone())::date - make_interval(months => ${months}))::date)`);
  }
  if (query.needsMaintenance) filters.push(needsMaintenance);
  if (query.lendable) filters.push(lendable);
  if (query.state) filters.push(sql`i.kind <> 'supply'`);
  if (query.state === "not_working") filters.push(currentHasGroup(["functional_condition.not_working"]));
  if (query.state === "recount") filters.push(sql`la.id is not null and la.pool_revision is distinct from i.pool_revision`);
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
    if (query.publicSearch) {
      filters.push(sql`(n.name ilike ${pattern} or i.tag ilike ${pattern} or i.serial ilike ${pattern}
        or i.model ilike ${pattern} or i.brand ilike ${pattern} or i.asset_number ilike ${pattern})`);
    } else if (q.length >= 3) {
      // One lookup per field, so each uses its own search index (migrations 0031 and 0036). Joined by "or" in a single
      // lookup, the database judges five index reads dearer than reading every item, and reads every item.
      const field = (column: string) => sql`select s.id from items s where ${sql.raw(`s.${column}`)} ilike ${pattern}`;
      filters.push(sql`i.id in (
        ${sql.join(["tag", "serial", "model", "ip_address", "anydesk_id", "brand", "asset_number"].map(field), sql` union all `)}
        union all select s.id from items s where s.name_id in (select m.id from item_names m where m.name ilike ${pattern})
        union all select s.id from items s where s.person_id in (select p.id from people p where p.name ilike ${pattern}))`);
    } else {
      // The search indexes work on three letters at a time, so one or two letters are looked for in one pass.
      filters.push(sql`(n.name ilike ${pattern} or i.tag ilike ${pattern} or i.serial ilike ${pattern}
        or i.model ilike ${pattern} or i.brand ilike ${pattern} or i.asset_number ilike ${pattern} or i.person_id in (select p.id from people p where p.name ilike ${pattern}) or i.ip_address ilike ${pattern} or i.anydesk_id ilike ${pattern})`);
    }
  }
  const where = sql.join(filters, sql` and `);
  const withLatest = Boolean(
    query.conditions?.length || query.physicalConditions?.length || query.issueTypes?.length || query.actions?.length || query.state === "recount",
  );
  return { from: pickJoins(withLatest, Boolean(query.needsMaintenance || query.lendable) || query.state === "not_working"), where, order: ORDER[query.sort ?? "newest"] };
}

/** One page of inventory, from sites still in use. */
export async function listInventory(db: Db, actor: Actor, query: InventoryQuery, allowed: LabScope = "all"): Promise<InventoryPage> {
  // Read before the items, so a change made in between is told again rather than missed.
  const changeCursor = Number(rows<{ c: string }>(await db.execute(sql`select coalesce(max(id), 0) as c from changes`))[0]?.c ?? 0);
  const picked = await pickItems(db, query, allowed);
  if (!picked) return { items: [], nextCursor: null, total: 0, changeCursor };
  const { from, where, order } = picked;
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const offset = Math.max(0, Number.parseInt(query.cursor ?? "0", 10) || 0);
  const total = Number(rows<{ n: string }>(await db.execute(sql`select count(*) as n ${from} where ${where}`))[0]?.n ?? 0);
  // The page is chosen first, by id, and only its rows get their full details. The ids are gathered into an array
  // first (`= any(array(...))`), so the per-row lookups (the current condition above all) run for the page only;
  // with `in (...)` the planner may work them out for every item and only then keep the page.
  const items = rows<ItemRow>(
    await db.execute(sql`
      select ${itemColumns} ${itemJoins}
      where i.id = any(array(select i.id ${from} where ${where} order by ${order} limit ${limit} offset ${offset}))
      order by ${order}`),
  );
  const nextCursor = offset + items.length < total ? String(offset + items.length) : null;
  return { items, nextCursor, total, changeCursor };
}

/** An item with everything its record says, for a file of the whole list. */
export type FullItem = ItemRow & {
  purchaseDate: string | null; supplier: string | null; unitCostMinor: number | null; currency: string | null; ipAddress: string | null; notes: string | null; retireReason: string | null;
  custom: Record<string, string> | null;
  /** Who has units of it now, with how many when it is more than one. */
  lentTo: string | null;
};
/** Every item a query is about, in its order, up to `most`. Read a thousand at a time, so one long list does not hold everything at once. */
export async function allItems(db: Db, query: InventoryQuery, most: number, allowed: LabScope = "all"): Promise<FullItem[]> {
  const picked = await pickItems(db, query, allowed);
  if (!picked) return [];
  const ids = rows<{ id: string }>(await db.execute(sql`select i.id ${picked.from} where ${picked.where} order by ${picked.order} limit ${most + 1}`)).map((row) => row.id);
  if (ids.length > most) throw validation([{ path: "query", message: `This list has more than ${most.toLocaleString("en-GB")} assets. Choose a site or a filter, and download it in parts.` }]);
  const found = new Map<string, FullItem>();
  for (let from = 0; from < ids.length; from += 1000) {
    for (const item of rows<FullItem>(await db.execute(sql`
      select ${itemColumns}, to_char(i.purchase_date, 'YYYY-MM-DD') as "purchaseDate", coalesce(pr.supplier, i.purchase_supplier) as supplier,
        coalesce(pr.unit_cost_minor, i.unit_cost_minor)::float8 as "unitCostMinor", coalesce(pr.currency, i.currency) as currency, i.ip_address as "ipAddress", i.notes, i.retire_reason as "retireReason", i.custom,
        (select string_agg(c.recipient_name || case when c.quantity - c.returned_quantity > 1 then ' (' || (c.quantity - c.returned_quantity) || ')' else '' end, '; ' order by c.number)
          from checkouts c where c.item_id = i.id and c.status = 'active') as "lentTo"
      ${itemJoins} left join purchase_receipts receipt on receipt.id = i.receipt_id left join purchase_requests pr on pr.id = receipt.request_id
      where i.id = any(${sql.param(ids.slice(from, from + 1000))}::uuid[])`))) found.set(item.id, item);
  }
  return ids.map((id) => found.get(id)).filter((item): item is FullItem => item !== undefined);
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
  purchase: {
    requestId: string | null; ref: string | null; supplier: string | null; orderReference: string | null;
    invoiceNumber: string | null; unitCostMinor: number | null; currency: string | null;
  };
  warranty: Warranty;
  /** The date from which the lab says it has had it, when that was stated at import. */
  inLabSince: string | null;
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
  /** Photos and documents on the item, current only (removed ones are listed with `includeRemoved`). */
  attachments: ItemAttachment[];
  /** The file of the current main photo, or null. */
  mainPhotoFileId: string | null;
  /** The audit that last verified it, with its reference (AU-00001); null when never verified. */
  lastVerifiedAuditId: string | null;
  lastVerifiedRef: string | null;
};

export async function getItemDetail(db: Db, actor: Actor, id: string, options: { includeRemoved?: boolean } = {}, allowed: LabScope = "all"): Promise<ItemDetail> {
  const found = rows<Omit<ItemDetail, "history" | "customValues" | "attachments" | "mainPhotoFileId">>(
    await db.execute(sql`
      select ${itemColumns}, to_char(i.purchase_date, 'YYYY-MM-DD') as "purchaseDate", to_char(i.in_lab_since, 'YYYY-MM-DD') as "inLabSince", i.notes, i.teaching_use as "teachingUse",
        i.core_role as "coreRole", i.ip_address as "ipAddress", i.anydesk_id as "anydeskId", i.specs, i.custom, i.retire_reason as "retireReason", u.name as "createdBy",
        jsonb_build_object('requestId', pr.id, 'ref', 'PR-' || lpad(pr.number::text, greatest(5, length(pr.number::text)), '0'),
          'supplier', coalesce(pr.supplier, i.purchase_supplier), 'orderReference', coalesce(pr.order_reference, i.purchase_reference),
          'invoiceNumber', coalesce(receipt.invoice_number, i.invoice_number), 'unitCostMinor', coalesce(pr.unit_cost_minor, i.unit_cost_minor),
          'currency', coalesce(pr.currency, i.currency)) as purchase,
        jsonb_build_object('provider', i.warranty_provider, 'start', i.warranty_start, 'end', i.warranty_end,
          'reference', i.warranty_reference, 'notes', i.warranty_notes) as warranty,
        i.last_verified_audit_id as "lastVerifiedAuditId",
        (select 'AU-' || lpad(va.number::text, 5, '0') from audits va where va.id = i.last_verified_audit_id) as "lastVerifiedRef"
      ${itemJoins} join users u on u.id = i.created_by
      left join purchase_receipts receipt on receipt.id = i.receipt_id
      left join purchase_requests pr on pr.id = receipt.request_id where i.id = ${id}`),
  )[0];
  // An item at a site the request may not see answers exactly as a missing one, so its existence is not revealed.
  if (!found || !inScope(allowed, found.labId)) throw notFound("That item no longer exists.");
  const history = rows<ItemDetail["history"][number]>(
    await db.execute(sql`
      select ${iso(sql`e.at`)} as at, e.action, coalesce(u.name, 'System') as actor, e.detail
      from audit_events e left join users u on u.id = e.actor_id
      where e.entity = 'item' and e.entity_id = ${id} order by e.id desc limit 100`),
  );
  const attachments = await listItemAttachments(db, id, options.includeRemoved ?? false);
  const mainPhotoFileId = attachments.find((entry) => entry.kind === "main_photo" && !entry.removedAt)?.fileId ?? null;
  return { ...found, customValues: await customValues(db, found.productTypeId, found.custom), history, attachments, mainPhotoFileId };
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
  const visible = new Set((await activeLabs(db)).map((lab) => lab.id));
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
