import { sql, type SQL } from "drizzle-orm";
import { todayIn } from "@/lib/domain/weeks";
import { visibleLabs, seesAllSites } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";

export type Purchase = {
  id: string;
  ref: string;
  labId: string;
  lab: string;
  description: string;
  itemId: string | null;
  /** Tag and name of the supply that deliveries are added to. */
  item: string | null;
  quantity: number;
  unit: string | null;
  reason: string | null;
  issueRef: string | null;
  workOrderRef: string | null;
  neededBy: string | null;
  requester: string;
  requesterId: string;
  status: "requested" | "approved" | "rejected" | "ordered" | "partly_received" | "received" | "cancelled";
  approvedQuantity: number | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  owner: string | null;
  ownerId: string | null;
  supplier: string | null;
  orderReference: string | null;
  orderedAt: string | null;
  expectedDate: string | null;
  /** Ordered, not all received, and past its expected date, judged today. */
  late: boolean;
  unitCostMinor: number | null;
  currency: string | null;
  receivedQuantity: number;
  /** Approved and not yet delivered. */
  outstanding: number;
  closeNote: string | null;
  version: number;
  createdAt: string;
  receipts: { quantity: number; receivedAt: string; receivedBy: string; note: string | null; addedToStock: boolean }[];
  cursor: string;
};

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
const uuids = (ids: string[]) => sql`(${sql.join(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => sql`${id}::uuid`), sql`, `)})`;
export const OPEN_STATUSES = ["requested", "approved", "ordered", "partly_received"] as const;

export type PurchaseQuery = { labId?: string; status?: string; open?: boolean; issueId?: string; ids?: string[]; after?: string; limit?: number };

/** Purchase requests of the labs a person may see, plus their own. Open ones first, then newest. */
export async function listPurchases(tx: Tx, actor: Actor, query: PurchaseQuery): Promise<Purchase[]> {
  const filters: SQL[] = [];
  if (!seesAllSites(actor)) {
    const labs = (await visibleLabs(tx, actor)).map((lab) => lab.id);
    filters.push(labs.length ? sql`(p.lab_id in ${uuids(labs)} or p.requester_id = ${actor.id})` : sql`p.requester_id = ${actor.id}`);
  }
  if (query.labId) filters.push(sql`p.lab_id = ${query.labId}`);
  if (query.status) filters.push(sql`p.status = ${query.status}`);
  if (query.open) filters.push(sql`p.status in (${sql.join(OPEN_STATUSES.map((status) => sql`${status}`), sql`, `)})`);
  if (query.issueId) filters.push(sql`p.issue_id = ${query.issueId}`);
  if (query.ids) filters.push(query.ids.length ? sql`p.id in ${uuids(query.ids)}` : sql`false`);
  const open = sql`(p.status in ('rejected', 'received', 'cancelled'))::int`;
  const after = /^([01])\|(\d{1,9})$/.exec(query.after ?? "");
  if (after) filters.push(sql`(${open}, -p.number) > (${Number(after[1])}, ${-Number(after[2])})`);
  const limit = query.limit ? sql`limit ${Math.min(Math.max(query.limit, 1), 501)}` : sql``;
  const today = todayIn();
  const found = rows<Omit<Purchase, "receipts" | "outstanding" | "late">>(
    await tx.execute(sql`
      select p.id, 'PR-' || lpad(p.number::text, greatest(5, length(p.number::text)), '0') as ref, p.lab_id as "labId", l.code || ' – ' || l.name as lab,
        p.description, p.item_id as "itemId", case when i.id is null then null else i.tag || ' ' || n.name end as item, p.quantity, p.unit, p.reason,
        case when s.id is null then null else 'ISS-' || lpad(s.number::text, greatest(5, length(s.number::text)), '0') end as "issueRef",
        case when w.id is null then null else 'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0') end as "workOrderRef",
        to_char(p.needed_by, 'YYYY-MM-DD') as "neededBy", ru.name as requester, p.requester_id as "requesterId", p.status,
        p.approved_quantity as "approvedQuantity", du.name as "decidedBy", ${iso("p.decided_at")} as "decidedAt", p.decision_note as "decisionNote",
        ou.name as owner, p.owner_id as "ownerId", p.supplier, p.order_reference as "orderReference", ${iso("p.ordered_at")} as "orderedAt",
        to_char(p.expected_date, 'YYYY-MM-DD') as "expectedDate", p.unit_cost_minor::float8 as "unitCostMinor", p.currency,
        p.received_quantity as "receivedQuantity", p.close_note as "closeNote", p.version, ${iso("p.created_at")} as "createdAt",
        ${open} || '|' || p.number as cursor
      from purchase_requests p join labs l on l.id = p.lab_id join users ru on ru.id = p.requester_id
        left join users du on du.id = p.decided_by left join users ou on ou.id = p.owner_id
        left join items i on i.id = p.item_id left join item_names n on n.id = i.name_id
        left join issues s on s.id = p.issue_id left join work_orders w on w.id = p.work_order_id
      where ${filters.length ? sql.join(filters, sql` and `) : sql`true`} order by ${open}, p.number desc ${limit}`),
  );
  if (found.length === 0) return [];
  const receipts = rows<Purchase["receipts"][number] & { requestId: string }>(
    await tx.execute(sql`
      select r.request_id as "requestId", r.quantity, ${iso("r.received_at")} as "receivedAt", u.name as "receivedBy", r.note, r.added_to_stock as "addedToStock"
      from purchase_receipts r join users u on u.id = r.received_by where r.request_id in ${uuids(found.map((entry) => entry.id))} order by r.received_at, r.id`),
  );
  return found.map((entry) => ({
    ...entry,
    outstanding: entry.approvedQuantity === null ? 0 : entry.approvedQuantity - entry.receivedQuantity,
    late: (entry.status === "ordered" || entry.status === "partly_received") && entry.expectedDate !== null && entry.expectedDate < today,
    receipts: receipts.filter((row) => row.requestId === entry.id).map(({ requestId: _requestId, ...row }) => row),
  }));
}
