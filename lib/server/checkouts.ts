import { sql, type SQL } from "drizzle-orm";
import { todayIn } from "@/lib/domain/weeks";
import { visibleLabs, seesAllSites } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { conflict } from "./errors";

export type Checkout = {
  id: string;
  ref: string;
  itemId: string;
  tag: string;
  itemName: string;
  labId: string;
  quantity: number;
  returnedQuantity: number;
  /** Units still out. */
  outstanding: number;
  recipientKind: "user" | "person" | "location";
  recipientUserId: string | null;
  /** The recipient's name as it was at handover. */
  recipient: string;
  purpose: string | null;
  dueDate: string | null;
  /** Still out after its due date, judged today. */
  overdue: boolean;
  checkedOutAt: string;
  checkedOutBy: string;
  status: "active" | "returned";
  closedAt: string | null;
  requestRef: string | null;
  acceptance: "not_required" | "pending" | "accepted" | "declined" | "cancelled";
  acceptanceAt: string | null;
  acceptanceNote: string | null;
  version: number;
  returns: { quantity: number; returnedAt: string; receivedBy: string; note: string | null; reason: "return" | "declined" | "recovery" | "lost" }[];
  /** Position in the list order; pass the last one back as `after` for the next page. */
  cursor: string;
};

export type CheckoutRequest = {
  id: string;
  ref: string;
  itemId: string;
  tag: string;
  itemName: string;
  labId: string;
  quantity: number;
  fulfilledQuantity: number;
  outstanding: number;
  requester: string;
  requesterId: string;
  purpose: string | null;
  neededBy: string | null;
  status: "pending" | "partly_fulfilled" | "fulfilled" | "cancelled";
  closeNote: string | null;
  version: number;
  createdAt: string;
};

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
const uuids = (ids: string[]) => sql`(${sql.join(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => sql`${id}::uuid`), sql`, `)})`;

/** Labs whose records a person may see; null means every lab. */
async function labScope(tx: Tx, actor: Actor): Promise<SQL | null> {
  if (seesAllSites(actor)) return null;
  const labs = (await visibleLabs(tx, actor)).map((lab) => lab.id);
  return labs.length ? sql`i.lab_id in ${uuids(labs)}` : sql`false`;
}

export type CheckoutQuery = { labId?: string; itemId?: string; status?: "active" | "returned"; ids?: string[]; awaitingMe?: boolean; after?: string; limit?: number };

/**
 * Checkouts a person may see: those of items in their labs, and those handed to them (so they can accept
 * or decline one from a lab they are not assigned to). Active first, then newest. No row limit unless asked.
 */
export async function listCheckouts(tx: Tx, actor: Actor, query: CheckoutQuery): Promise<Checkout[]> {
  const labs = await labScope(tx, actor);
  const filters: SQL[] = [labs ? sql`(${labs} or c.recipient_user_id = ${actor.id})` : sql`true`];
  if (query.labId) filters.push(sql`i.lab_id = ${query.labId}`);
  if (query.itemId) filters.push(sql`c.item_id = ${query.itemId}`);
  if (query.status) filters.push(sql`c.status = ${query.status}`);
  if (query.ids) filters.push(query.ids.length ? sql`c.id in ${uuids(query.ids)}` : sql`false`);
  if (query.awaitingMe) filters.push(sql`c.recipient_user_id = ${actor.id} and c.status = 'active' and c.acceptance = 'pending'`);
  const after = /^([01])\|(\d{1,9})$/.exec(query.after ?? "");
  if (after) filters.push(sql`((c.status = 'returned')::int, -c.number) > (${Number(after[1])}, ${-Number(after[2])})`);
  const limit = query.limit ? sql`limit ${Math.min(Math.max(query.limit, 1), 501)}` : sql``;
  const today = todayIn();
  const found = rows<Omit<Checkout, "returns" | "outstanding" | "overdue">>(
    await tx.execute(sql`
      select c.id, 'CO-' || lpad(c.number::text, greatest(5, length(c.number::text)), '0') as ref, c.item_id as "itemId", i.tag, n.name as "itemName", i.lab_id as "labId",
        c.quantity, c.returned_quantity as "returnedQuantity", c.recipient_kind as "recipientKind", c.recipient_user_id as "recipientUserId",
        c.recipient_name as recipient, c.purpose, to_char(c.due_date, 'YYYY-MM-DD') as "dueDate", ${iso("c.checked_out_at")} as "checkedOutAt",
        u.name as "checkedOutBy", c.status, ${iso("c.closed_at")} as "closedAt",
        case when r.id is null then null else 'RQ-' || lpad(r.number::text, greatest(5, length(r.number::text)), '0') end as "requestRef",
        c.acceptance, ${iso("c.acceptance_at")} as "acceptanceAt", c.acceptance_note as "acceptanceNote", c.version,
        (c.status = 'returned')::int || '|' || c.number as cursor
      from checkouts c join items i on i.id = c.item_id join item_names n on n.id = i.name_id join users u on u.id = c.checked_out_by
        left join checkout_requests r on r.id = c.request_id
      where ${sql.join(filters, sql` and `)} order by (c.status = 'returned')::int, c.number desc ${limit}`),
  );
  if (found.length === 0) return [];
  const returns = rows<Checkout["returns"][number] & { checkoutId: string }>(
    await tx.execute(sql`
      select x.checkout_id as "checkoutId", x.quantity, ${iso("x.returned_at")} as "returnedAt", u.name as "receivedBy", x.note, x.reason
      from checkout_returns x join users u on u.id = x.received_by where x.checkout_id in ${uuids(found.map((entry) => entry.id))} order by x.returned_at, x.id`),
  );
  return found.map((entry) => ({
    ...entry,
    outstanding: entry.quantity - entry.returnedQuantity,
    overdue: entry.status === "active" && entry.dueDate !== null && entry.dueDate < today,
    returns: returns.filter((row) => row.checkoutId === entry.id).map(({ checkoutId: _checkoutId, ...row }) => row),
  }));
}

/** Requests a person may see: those for items in their labs, and their own. Open ones first, oldest first. */
export async function listRequests(tx: Tx, actor: Actor, query: { labId?: string; itemId?: string; open?: boolean; ids?: string[] }): Promise<CheckoutRequest[]> {
  const labs = await labScope(tx, actor);
  const filters: SQL[] = [labs ? sql`(${labs} or r.requester_id = ${actor.id})` : sql`true`];
  if (query.labId) filters.push(sql`i.lab_id = ${query.labId}`);
  if (query.itemId) filters.push(sql`r.item_id = ${query.itemId}`);
  if (query.open) filters.push(sql`r.status in ('pending', 'partly_fulfilled')`);
  if (query.ids) filters.push(query.ids.length ? sql`r.id in ${uuids(query.ids)}` : sql`false`);
  return rows<Omit<CheckoutRequest, "outstanding">>(
    await tx.execute(sql`
      select r.id, 'RQ-' || lpad(r.number::text, greatest(5, length(r.number::text)), '0') as ref, r.item_id as "itemId", i.tag, n.name as "itemName", i.lab_id as "labId",
        r.quantity, r.fulfilled_quantity as "fulfilledQuantity", u.name as requester, r.requester_id as "requesterId", r.purpose,
        to_char(r.needed_by, 'YYYY-MM-DD') as "neededBy", r.status, r.close_note as "closeNote", r.version, ${iso("r.created_at")} as "createdAt"
      from checkout_requests r join items i on i.id = r.item_id join item_names n on n.id = i.name_id join users u on u.id = r.requester_id
      where ${sql.join(filters, sql` and `)} order by (r.status not in ('pending', 'partly_fulfilled')), r.number ${query.open ? sql`` : sql`limit 300`}`),
  ).map((entry) => ({ ...entry, outstanding: entry.quantity - entry.fulfilledQuantity }));
}

/** Units of an item that are in someone's hands right now. Call with the item row locked. */
export async function checkedOutUnits(tx: Tx, itemId: string): Promise<number> {
  return rows<{ n: number }>(await tx.execute(sql`select coalesce(sum(quantity - returned_quantity), 0)::int as n from checkouts where item_id = ${itemId} and status = 'active'`))[0]!.n;
}

/**
 * Refuses an operation that needs units which are checked out. `needed` is how many units the operation
 * takes away from the lab (all of them when omitted). Call with the item row locked.
 */
export async function requireNotCheckedOut(tx: Tx, item: { id: string; quantity: number; tag?: string }, needed?: number): Promise<void> {
  const out = await checkedOutUnits(tx, item.id);
  if (out === 0) return;
  const free = item.quantity - out;
  if (needed !== undefined && needed <= free) return;
  throw conflict(
    "CHECKED_OUT",
    needed === undefined || item.quantity === 1
      ? `${item.tag ?? "This item"} is checked out. Record its return first.`
      : `${item.tag ?? "This item"} has ${out} of ${item.quantity} units checked out, so only ${free} can be used here. Record the returns first.`,
    [{ path: "quantity", message: `${out} checked out; ${free} free.` }],
  );
}
