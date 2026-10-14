import { sql } from "drizzle-orm";
import { visibleLabs, type LabRef, seesAllSites } from "./access";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import { forbidden, notFound } from "./errors";

export type TransferLine = {
  id: string;
  itemId: string;
  tag: string;
  name: string;
  tracking: "individual" | "group" | "stock";
  stockUnit: string | null;
  quantity: number;
  receivedQuantity: number;
  /** Confirmed back on the sending lab's records (returned, or never dispatched). */
  returnedQuantity: number;
  /** Confirmed lost and written off by an administrator. */
  writtenOffQuantity: number;
  /** Dispatched and not yet received, returned or written off. Held: not available to either lab. */
  unresolved: number;
  /** Only part of a grouped record was sent. */
  split: boolean;
  receivedBy: string | null;
  receivedAt: string | null;
};

export type TransferOrder = {
  id: string;
  ref: string;
  status: "in_transit" | "partially_received" | "closed_unresolved" | "received" | "cancelled";
  /** Closed with units that never arrived. */
  discrepancy: boolean;
  note: string | null;
  closeNote: string | null;
  fromLab: LabRef;
  toLab: LabRef;
  createdBy: string;
  createdAt: string;
  completedAt: string | null;
  version: number;
  /** The transfer's sequence number. Paging continues from this, not from the displayed reference. */
  cursorNumber: number;
  /** Closed under the earlier rule that restored undelivered units to the sender without evidence. */
  legacyRestored: boolean;
  lines: TransferLine[];
  /** How units that did not arrive were accounted for, oldest first. */
  resolutions: { kind: "returned_to_sender" | "never_dispatched" | "written_off" | "reported_lost"; quantity: number; note: string; lineId: string; actor: string; at: string }[];
};

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

async function load(tx: Tx, where: ReturnType<typeof sql>, limit: number | null): Promise<TransferOrder[]> {
  const orders = rows<Omit<TransferOrder, "lines" | "fromLab" | "toLab" | "resolutions"> & { fromId: string; fromCode: string; fromName: string; toId: string; toCode: string; toName: string }>(
    await tx.execute(sql`
      select o.id, 'TR-' || lpad(o.number::text, greatest(5, length(o.number::text)), '0') as ref, o.number as "cursorNumber", o.status, o.discrepancy, o.note, o.close_note as "closeNote",
        f.id as "fromId", f.code as "fromCode", f.name as "fromName", d.id as "toId", d.code as "toCode", d.name as "toName",
        u.name as "createdBy", ${iso("o.created_at")} as "createdAt", ${iso("o.completed_at")} as "completedAt", o.version, o.legacy_restored as "legacyRestored"
      from transfer_orders o join labs f on f.id = o.from_lab_id join labs d on d.id = o.to_lab_id join users u on u.id = o.created_by
      where ${where} order by o.number desc ${limit === null ? sql`` : sql`limit ${limit}`}`),
  );
  if (orders.length === 0) return [];
  const lines = rows<TransferLine & { orderId: string }>(
    await tx.execute(sql`
      select l.id, l.order_id as "orderId", l.item_id as "itemId", i.tag, n.name, i.tracking, i.stock_unit as "stockUnit",
        l.quantity, l.received_quantity as "receivedQuantity", l.returned_quantity as "returnedQuantity", l.written_off_quantity as "writtenOffQuantity",
        l.quantity - l.received_quantity - l.returned_quantity - l.written_off_quantity as unresolved, l.split, r.name as "receivedBy", ${iso("l.received_at")} as "receivedAt"
      from transfer_lines l join items i on i.id = l.item_id join item_names n on n.id = i.name_id left join users r on r.id = l.received_by
      where l.order_id in (${sql.join(orders.map((order) => sql`${order.id}::uuid`), sql`, `)}) order by i.tag`),
  );
  const resolutions = rows<TransferOrder["resolutions"][number] & { orderId: string }>(
    await tx.execute(sql`
      select r.order_id as "orderId", r.line_id as "lineId", r.kind, r.quantity, r.note, u.name as actor, ${iso("r.created_at")} as at
      from transfer_resolutions r join users u on u.id = r.actor_id
      where r.order_id in (${sql.join(orders.map((order) => sql`${order.id}::uuid`), sql`, `)}) order by r.created_at, r.id`),
  );
  return orders.map(({ fromId, fromCode, fromName, toId, toCode, toName, ...order }) => ({
    ...order,
    fromLab: { id: fromId, code: fromCode, name: fromName },
    toLab: { id: toId, code: toCode, name: toName },
    lines: lines.filter((line) => line.orderId === order.id).map(({ orderId: _orderId, ...line }) => line),
    resolutions: resolutions.filter((entry) => entry.orderId === order.id).map(({ orderId: _orderId, ...entry }) => entry),
  }));
}

/** One transfer, without a permission check: for use inside a write that has already checked. */
export async function readTransfer(tx: Tx, id: string): Promise<TransferOrder> {
  const found = (await load(tx, sql`o.id = ${id}`, 1))[0];
  if (!found) throw notFound("That transfer no longer exists.");
  return found;
}

/** A transfer is visible to people who may see its source or its destination lab. */
export async function getTransfer(db: Db, actor: Actor, id: string): Promise<TransferOrder> {
  const found = await readTransfer(db, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000");
  if (!seesAllSites(actor)) {
    const labs = new Set((await visibleLabs(db, actor)).map((lab) => lab.id));
    if (!labs.has(found.fromLab.id) && !labs.has(found.toLab.id)) throw forbidden("You are not assigned to either site of that transfer.", "NOT_ASSIGNED");
  }
  return found;
}

const FINISHED_PAGE = 50;
const UNRESOLVED = sql`o.status in ('in_transit', 'partially_received', 'closed_unresolved')`;

/**
 * Transfers a person may see. Every transfer that still has something outstanding is always returned,
 * however old, because those need action. Finished transfers follow newest first, 50 at a time:
 * pass `before` (the cursor of the previous page) for older ones.
 */
export async function listTransfers(db: Db, actor: Actor, before?: number): Promise<{ transfers: TransferOrder[]; nextCursor: number | null }> {
  let scope = sql`true`;
  if (!seesAllSites(actor)) {
    const labs = (await visibleLabs(db, actor)).map((lab) => lab.id);
    if (labs.length === 0) return { transfers: [], nextCursor: null };
    const list = sql`(${sql.join(labs.map((id) => sql`${id}::uuid`), sql`, `)})`;
    scope = sql`(o.from_lab_id in ${list} or o.to_lab_id in ${list})`;
  }
  const older = Number.isInteger(before) && before! > 0 ? sql`and o.number < ${before}` : sql``;
  const finished = await load(db, sql`${scope} and not ${UNRESOLVED} ${older}`, FINISHED_PAGE + 1);
  const more = finished.length > FINISHED_PAGE;
  const shown = more ? finished.slice(0, FINISHED_PAGE) : finished;
  const unresolved = before ? [] : await load(db, sql`${scope} and ${UNRESOLVED}`, null);
  return { transfers: [...unresolved, ...shown], nextCursor: more ? shown.at(-1)!.cursorNumber : null };
}