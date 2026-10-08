import { sql } from "drizzle-orm";
import { visibleLabs, type LabRef } from "./access";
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
  returnedQuantity: number;
  /** Dispatched and neither received nor returned yet. */
  outstanding: number;
  receivedBy: string | null;
  receivedAt: string | null;
};

export type TransferOrder = {
  id: string;
  ref: string;
  status: "in_transit" | "partially_received" | "received" | "cancelled";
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
  lines: TransferLine[];
};

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

async function load(tx: Tx, where: ReturnType<typeof sql>, limit: number): Promise<TransferOrder[]> {
  const orders = rows<Omit<TransferOrder, "lines" | "fromLab" | "toLab"> & { fromId: string; fromCode: string; fromName: string; toId: string; toCode: string; toName: string }>(
    await tx.execute(sql`
      select o.id, 'TR-' || lpad(o.number::text, 5, '0') as ref, o.status, o.discrepancy, o.note, o.close_note as "closeNote",
        f.id as "fromId", f.code as "fromCode", f.name as "fromName", d.id as "toId", d.code as "toCode", d.name as "toName",
        u.name as "createdBy", ${iso("o.created_at")} as "createdAt", ${iso("o.completed_at")} as "completedAt", o.version
      from transfer_orders o join labs f on f.id = o.from_lab_id join labs d on d.id = o.to_lab_id join users u on u.id = o.created_by
      where ${where} order by o.number desc limit ${limit}`),
  );
  if (orders.length === 0) return [];
  const lines = rows<TransferLine & { orderId: string }>(
    await tx.execute(sql`
      select l.id, l.order_id as "orderId", l.item_id as "itemId", i.tag, n.name, i.tracking, i.stock_unit as "stockUnit",
        l.quantity, l.received_quantity as "receivedQuantity", l.returned_quantity as "returnedQuantity",
        l.quantity - l.received_quantity - l.returned_quantity as outstanding, r.name as "receivedBy", ${iso("l.received_at")} as "receivedAt"
      from transfer_lines l join items i on i.id = l.item_id join item_names n on n.id = i.name_id left join users r on r.id = l.received_by
      where l.order_id in (${sql.join(orders.map((order) => sql`${order.id}::uuid`), sql`, `)}) order by i.tag`),
  );
  return orders.map(({ fromId, fromCode, fromName, toId, toCode, toName, ...order }) => ({
    ...order,
    fromLab: { id: fromId, code: fromCode, name: fromName },
    toLab: { id: toId, code: toCode, name: toName },
    lines: lines.filter((line) => line.orderId === order.id).map(({ orderId: _orderId, ...line }) => line),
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
  if (actor.role === "technician") {
    const labs = new Set((await visibleLabs(db, actor)).map((lab) => lab.id));
    if (!labs.has(found.fromLab.id) && !labs.has(found.toLab.id)) throw forbidden("You are not assigned to either lab of that transfer.", "NOT_ASSIGNED");
  }
  return found;
}

export async function listTransfers(db: Db, actor: Actor): Promise<TransferOrder[]> {
  if (actor.role !== "technician") return load(db, sql`true`, 100);
  const labs = (await visibleLabs(db, actor)).map((lab) => lab.id);
  if (labs.length === 0) return [];
  const list = sql`(${sql.join(labs.map((id) => sql`${id}::uuid`), sql`, `)})`;
  return load(db, sql`(o.from_lab_id in ${list} or o.to_lab_id in ${list})`, 100);
}