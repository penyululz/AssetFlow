import { labIn, type LabScope } from "../sites/labs";
import { sql, type SQL } from "drizzle-orm";
import type { HandoutState } from "@/lib/domain/condition";
import { todayIn } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict } from "../errors";
import { iso, likePattern, uuids } from "../query-helpers";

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
  /** Why it was handed out in a doubtful condition; null when none was given. */
  conditionReason: string | null;
  included: string | null;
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
  /** Each time another return date was agreed, oldest first. A date of null is none. */
  dueChanges: { from: string | null; to: string | null; at: string; by: string; note: string | null }[];
  returns: { quantity: number; returnedAt: string; receivedBy: string; note: string | null; reason: "return" | "declined" | "recovery" | "lost" }[];
  /** Position in the list order; pass the last one back as `after` for the next page. */
  cursor: string;
};

export type CheckoutRequest = {
  /** Only for people who hand out, on an open request: what is known about the units. Never sent to the borrower. */
  handout?: HandoutState;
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
  /** The dates asked for, and the dates staff set aside (inclusive). */
  wantedFrom: string | null;
  wantedUntil: string | null;
  reservedFrom: string | null;
  reservedUntil: string | null;
  status: "pending" | "reserved" | "partly_fulfilled" | "fulfilled" | "cancelled";
  closeNote: string | null;
  /** Every change of state, oldest first. */
  history: { from: string | null; to: string; actor: string; note: string | null; reservedFrom: string | null; reservedUntil: string | null; at: string }[];
  version: number;
  createdAt: string;
};

export type CheckoutQuery = {
  labId?: string; itemId?: string; status?: "active" | "returned"; ids?: string[]; awaitingMe?: boolean; after?: string; limit?: number;
  /** Only checkouts at these sites. */
  labs?: LabScope;
  /** Only what is still out after its return date, judged today. */
  overdue?: boolean;
  /** Words to find in who has it, what it is, its tag, what it is for, or the loan's reference. */
  q?: string;
  /** Only handovers waiting for this person to confirm them. */
  recipientUserId?: string;
};

/** Checkouts, active first, then newest. No row limit unless asked. */
export async function listCheckouts(tx: Tx, actor: Actor, query: CheckoutQuery): Promise<Checkout[]> {
  const filters: SQL[] = [sql`true`];
  if (query.labId) filters.push(sql`i.lab_id = ${query.labId}`);
  if (query.itemId) filters.push(sql`c.item_id = ${query.itemId}`);
  if (query.status) filters.push(sql`c.status = ${query.status}`);
  if (query.overdue) filters.push(sql`c.status = 'active' and c.due_date < ${todayIn()}::date`);
  const words = query.q?.trim().replace(/\s+/g, " ").slice(0, 200);
  if (words) {
    const pattern = likePattern(words);
    filters.push(sql`(c.recipient_name ilike ${pattern} or n.name ilike ${pattern} or i.tag ilike ${pattern} or c.purpose ilike ${pattern}
      or 'CO-' || lpad(c.number::text, greatest(5, length(c.number::text)), '0') ilike ${pattern})`);
  }
  if (query.ids) filters.push(query.ids.length ? sql`c.id in ${uuids(query.ids)}` : sql`false`);
  if (query.awaitingMe) filters.push(sql`c.status = 'active' and c.acceptance = 'pending'`);
  if (query.labs) filters.push(labIn(sql`i.lab_id`, query.labs));
  if (query.recipientUserId) filters.push(sql`c.recipient_user_id = ${query.recipientUserId}`);
  const after = /^([01])\|(\d{1,9})$/.exec(query.after ?? "");
  if (after) filters.push(sql`((c.status = 'returned')::int, -c.number) > (${Number(after[1])}, ${-Number(after[2])})`);
  const limit = query.limit ? sql`limit ${Math.min(Math.max(query.limit, 1), 501)}` : sql``;
  const today = todayIn();
  const found = rows<Omit<Checkout, "returns" | "dueChanges" | "outstanding" | "overdue">>(
    await tx.execute(sql`
      select c.id, 'CO-' || lpad(c.number::text, greatest(5, length(c.number::text)), '0') as ref, c.item_id as "itemId", i.tag, n.name as "itemName", i.lab_id as "labId",
        c.quantity, c.returned_quantity as "returnedQuantity", c.recipient_kind as "recipientKind", c.recipient_user_id as "recipientUserId",
        c.recipient_name as recipient, c.purpose, c.included, c.condition_reason as "conditionReason", to_char(c.due_date, 'YYYY-MM-DD') as "dueDate", ${iso("c.checked_out_at")} as "checkedOutAt",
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
  const changes = rows<Checkout["dueChanges"][number] & { checkoutId: string }>(
    await tx.execute(sql`
      select e.entity_id as "checkoutId", e.detail->>'from' as "from", e.detail->>'to' as "to", e.detail->>'note' as note, u.name as by, ${iso("e.at")} as at
      from audit_events e join users u on u.id = e.actor_id
      where e.entity = 'checkout' and e.entity_id in (${sql.join(found.map((entry) => sql`${entry.id}`), sql`, `)}) and e.action = 'checkout.due' order by e.id`),
  );
  return found.map((entry) => ({
    ...entry,
    dueChanges: changes.filter((row) => row.checkoutId === entry.id).map(({ checkoutId: _checkoutId, ...row }) => row),
    outstanding: entry.quantity - entry.returnedQuantity,
    overdue: entry.status === "active" && entry.dueDate !== null && entry.dueDate < today,
    returns: returns.filter((row) => row.checkoutId === entry.id).map(({ checkoutId: _checkoutId, ...row }) => row),
  }));
}

/**
 * Names to offer when something is handed out: the people in charge and whoever borrowed before, latest first, each once
 * as it was last written. Picking one keeps "Ben Ong" and "ben ong" from becoming two borrowers.
 */
export async function borrowerNames(tx: Tx): Promise<string[]> {
  return rows<{ name: string }>(await tx.execute(sql`
    select name from (
      select distinct on (lower(name)) name, at from (
        select recipient_name as name, checked_out_at as at from checkouts where recipient_kind <> 'location'
        union all select name, created_at from people where active) every
      order by lower(name), at desc) latest
    order by at desc limit 200`)).map((row) => row.name);
}

/** Requests for equipment. Open ones first, oldest first. */
export async function listRequests(
  tx: Tx, actor: Actor, query: { labId?: string; itemId?: string; open?: boolean; ids?: string[]; labs?: LabScope; requesterId?: string },
): Promise<CheckoutRequest[]> {
  const filters: SQL[] = [sql`true`];
  if (query.labs) filters.push(labIn(sql`i.lab_id`, query.labs));
  if (query.requesterId) filters.push(sql`r.requester_id = ${query.requesterId}`);
  if (query.labId) filters.push(sql`i.lab_id = ${query.labId}`);
  if (query.itemId) filters.push(sql`r.item_id = ${query.itemId}`);
  if (query.open) filters.push(sql`r.status in ('pending', 'reserved', 'partly_fulfilled')`);
  if (query.ids) filters.push(query.ids.length ? sql`r.id in ${uuids(query.ids)}` : sql`false`);
  const found = rows<Omit<CheckoutRequest, "outstanding" | "history">>(
    await tx.execute(sql`
      select r.id, 'RQ-' || lpad(r.number::text, greatest(5, length(r.number::text)), '0') as ref, r.item_id as "itemId", i.tag, n.name as "itemName", i.lab_id as "labId",
        r.quantity, r.fulfilled_quantity as "fulfilledQuantity", u.name as requester, r.requester_id as "requesterId", r.purpose,
        to_char(r.needed_by, 'YYYY-MM-DD') as "neededBy", to_char(r.wanted_from, 'YYYY-MM-DD') as "wantedFrom", to_char(r.wanted_until, 'YYYY-MM-DD') as "wantedUntil",
        to_char(r.reserved_from, 'YYYY-MM-DD') as "reservedFrom", to_char(r.reserved_until, 'YYYY-MM-DD') as "reservedUntil", r.status, r.close_note as "closeNote", r.version, ${iso("r.created_at")} as "createdAt"
      from checkout_requests r join items i on i.id = r.item_id join item_names n on n.id = i.name_id join users u on u.id = r.requester_id
      where ${sql.join(filters, sql` and `)} order by (r.status not in ('pending', 'reserved', 'partly_fulfilled')), r.number ${query.open ? sql`` : sql`limit 300`}`),
  );
  if (!found.length) return [];
  const steps = rows<CheckoutRequest["history"][number] & { requestId: string }>(await tx.execute(sql`
    select e.request_id as "requestId", e.from_status as from, e.to_status as to, u.name as actor, e.note,
      to_char(e.reserved_from, 'YYYY-MM-DD') as "reservedFrom", to_char(e.reserved_until, 'YYYY-MM-DD') as "reservedUntil", ${iso("e.at")} as at
    from checkout_request_events e join users u on u.id = e.actor_id where e.request_id in ${uuids(found.map((entry) => entry.id))} order by e.id`));
  return found.map((entry) => ({
    ...entry,
    outstanding: entry.quantity - entry.fulfilledQuantity,
    history: steps.filter((step) => step.requestId === entry.id).map(({ requestId: _requestId, ...step }) => step),
  }));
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
