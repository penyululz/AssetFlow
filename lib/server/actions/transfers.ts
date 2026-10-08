import { sql } from "drizzle-orm";
import { requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { readTransfer, type TransferOrder } from "../transfers";
import { allocateTag } from "./item-create";
import { inTransit, versionConflict } from "./item-edit";
import { insufficient } from "./stock";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 300) || null : null);

async function moveStock(tx: Tx, actor: Actor, itemId: string, labId: string, kind: "transfer_out" | "transfer_in", delta: number, note: string) {
  const updated = rows<{ quantity: number }>(await tx.execute(sql`update items set quantity = quantity + ${delta} where id = ${itemId} returning quantity`))[0]!;
  await tx.execute(sql`
    insert into stock_movements (item_id, kind, delta, balance_after, note, actor_id) values (${itemId}, ${kind}, ${delta}, ${updated.quantity}, ${note}, ${actor.id})`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, ${`stock.${kind}`}, 'item', ${itemId}, ${labId}, ${JSON.stringify({ delta, balance: updated.quantity, note })}::jsonb)`);
}

async function audit(tx: Tx, actor: Actor, action: string, order: { id: string; from: string; to: string }, detail: Record<string, unknown>) {
  for (const labId of [order.from, order.to]) {
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, ${action}, 'transfer', ${order.id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
  }
}

// ---- transfer.dispatch ------------------------------------------------------

export type DispatchInput = { fromLabId: string; toLabId: string; note: string | null; lines: { itemId: string; quantity: number | null }[] };

export function parseDispatch(payload: unknown): DispatchInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.fromLabId)) issues.push({ path: "fromLabId", message: "Choose the lab the items are leaving." });
  if (!isUuid(source.toLabId)) issues.push({ path: "toLabId", message: "Choose the lab the items are going to." });
  else if (source.toLabId === source.fromLabId) issues.push({ path: "toLabId", message: "Choose a different lab to send to." });
  const list = Array.isArray(source.lines) ? source.lines : [];
  if (list.length < 1 || list.length > 100) issues.push({ path: "lines", message: "Add between 1 and 100 items to the transfer." });
  const seen = new Set<string>();
  const lines = list.map((entry, row) => {
    const line = (entry ?? {}) as Record<string, unknown>;
    if (!isUuid(line.itemId)) issues.push({ path: "itemId", message: "Choose an item.", row });
    else if (seen.has(line.itemId)) issues.push({ path: "itemId", message: "This item is listed twice.", row });
    else seen.add(line.itemId);
    const quantity = line.quantity === undefined || line.quantity === null ? null : Number(line.quantity);
    if (quantity !== null && (!Number.isInteger(quantity) || quantity < 1)) issues.push({ path: "quantity", message: "Enter a whole number of 1 or more.", row });
    return { itemId: String(line.itemId), quantity };
  });
  if (issues.length) throw validation(issues);
  return { fromLabId: source.fromLabId as string, toLabId: source.toLabId as string, note: text(source.note), lines };
}

type ItemState = { id: string; lab_id: string; tracking: string; quantity: number; stock_unit: string | null; tag: string; archived: boolean; lifecycle: string; in_transit: boolean };

export async function runDispatch(tx: Tx, actor: Actor, input: DispatchInput): Promise<{ transfer: TransferOrder }> {
  await requireLabWrite(tx, actor, input.fromLabId);
  const target = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from labs where id = ${input.toLabId}`))[0];
  if (!target || target.archived) throw validation([{ path: "toLabId", message: "Choose a lab that is in use." }]);

  // Items are locked in one fixed order, so two transfers that share items cannot deadlock.
  const ids = input.lines.map((line) => line.itemId).sort();
  const states = new Map(
    rows<ItemState>(
      await tx.execute(sql`
        select id, lab_id, tracking, quantity, stock_unit, tag, archived_at is not null as archived, lifecycle, transit_order_id is not null as in_transit
        from items where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) order by id for update`),
    ).map((item) => [item.id, item]),
  );
  const issues: Issue[] = [];
  input.lines.forEach((line, row) => {
    const item = states.get(line.itemId);
    if (!item || item.lab_id !== input.fromLabId || item.archived) issues.push({ path: "itemId", message: "This item is not in the lab it is being sent from.", row });
    else if (item.tracking === "stock" && line.quantity === null) issues.push({ path: "quantity", message: "Enter how many to send.", row });
  });
  if (issues.length) throw validation(issues);
  for (const line of input.lines) {
    const item = states.get(line.itemId)!;
    if (item.in_transit) throw inTransit();
    if (item.lifecycle !== "active") throw conflict("NOT_ACTIVE", `${item.tag} is retired or disposed of and cannot be sent.`);
    if (item.tracking === "stock" && line.quantity! > item.quantity) throw insufficient(item.quantity, item.stock_unit ?? "units", line.quantity!, "send");
  }

  const order = rows<{ id: string; number: number }>(
    await tx.execute(sql`
      insert into transfer_orders (from_lab_id, to_lab_id, note, created_by) values (${input.fromLabId}, ${input.toLabId}, ${input.note}, ${actor.id})
      returning id, number`),
  )[0]!;
  const ref = `TR-${String(order.number).padStart(5, "0")}`;
  for (const line of input.lines) {
    const item = states.get(line.itemId)!;
    const quantity = item.tracking === "stock" ? line.quantity! : item.quantity;
    await tx.execute(sql`insert into transfer_lines (order_id, item_id, quantity) values (${order.id}, ${item.id}, ${quantity})`);
    if (item.tracking === "stock") await moveStock(tx, actor, item.id, input.fromLabId, "transfer_out", -quantity, `Sent on ${ref}`);
    else await tx.execute(sql`update items set transit_order_id = ${order.id} where id = ${item.id}`);
  }
  await audit(tx, actor, "transfer.dispatch", { id: order.id, from: input.fromLabId, to: input.toLabId }, { ref, lines: input.lines.length });
  return { transfer: await readTransfer(tx, order.id) };
}

// ---- shared: lock an open order ---------------------------------------------

type OrderState = { id: string; number: number; from_lab_id: string; to_lab_id: string; status: string; version: number };
type LineState = { id: string; item_id: string; quantity: number; received_quantity: number; returned_quantity: number; tracking: string; name_id: string; stock_unit: string | null };

async function lockOrder(tx: Tx, id: string, expectedVersion: number): Promise<OrderState> {
  const order = rows<OrderState>(await tx.execute(sql`select id, number, from_lab_id, to_lab_id, status, version from transfer_orders where id = ${id} for update`))[0];
  if (!order) throw notFound("That transfer no longer exists.");
  if (order.version !== expectedVersion) throw versionConflict("transfer");
  if (order.status === "received" || order.status === "cancelled") throw conflict("TRANSFER_CLOSED", "This transfer is already finished.");
  return order;
}

const lockLines = async (tx: Tx, orderId: string) =>
  rows<LineState>(
    await tx.execute(sql`
      select l.id, l.item_id, l.quantity, l.received_quantity, l.returned_quantity, i.tracking, i.name_id, i.stock_unit
      from transfer_lines l join items i on i.id = l.item_id where l.order_id = ${orderId} order by l.id for update of l`),
  );

function parseOrderRef(source: Record<string, unknown>, issues: Issue[]) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That transfer no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
}

// ---- transfer.receive -------------------------------------------------------

export type ReceiveInput = { id: string; expectedVersion: number; lines: { lineId: string; quantity: number }[] };

export function parseReceive(payload: unknown): ReceiveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseOrderRef(source, issues);
  const list = Array.isArray(source.lines) ? source.lines : [];
  if (list.length === 0) issues.push({ path: "lines", message: "Enter what arrived for at least one line." });
  const lines = list.map((entry, row) => {
    const line = (entry ?? {}) as Record<string, unknown>;
    if (!isUuid(line.lineId)) issues.push({ path: "lineId", message: "That line is not part of this transfer.", row });
    if (!Number.isInteger(line.quantity) || (line.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter a whole number of 1 or more.", row });
    return { lineId: String(line.lineId), quantity: Number(line.quantity) };
  });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, lines };
}

/** The destination lab's stock record for this supply, created with its own tag the first time. */
async function destinationSupply(tx: Tx, actor: Actor, line: LineState, toLabId: string): Promise<string> {
  const existing = rows<{ id: string }>(
    await tx.execute(sql`
      select id from items where lab_id = ${toLabId} and name_id = ${line.name_id} and tracking = 'stock' and stock_unit is not distinct from ${line.stock_unit}
        and archived_at is null and lifecycle = 'active' order by created_at limit 1 for update`),
  )[0];
  if (existing) return existing.id;
  const lab = rows<{ code: string }>(await tx.execute(sql`select code from labs where id = ${toLabId}`))[0]!;
  const tag = await allocateTag(tx, toLabId, lab.code, "supply");
  return rows<{ id: string }>(
    await tx.execute(sql`
      insert into items (lab_id, name_id, kind, tracking, quantity, stock_unit, tag, created_by)
      values (${toLabId}, ${line.name_id}, 'supply', 'stock', 0, ${line.stock_unit}, ${tag}, ${actor.id}) returning id`),
  )[0]!.id;
}

export async function runReceive(tx: Tx, actor: Actor, input: ReceiveInput): Promise<{ transfer: TransferOrder }> {
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  await requireLabWrite(tx, actor, order.to_lab_id);
  const lines = new Map((await lockLines(tx, order.id)).map((line) => [line.id, line]));
  const ref = `TR-${String(order.number).padStart(5, "0")}`;
  for (const [row, entry] of input.lines.entries()) {
    const line = lines.get(entry.lineId);
    if (!line) throw validation([{ path: "lineId", message: "That line is not part of this transfer.", row }]);
    const outstanding = line.quantity - line.received_quantity - line.returned_quantity;
    if (entry.quantity > outstanding) {
      throw conflict("OVER_RECEIPT", `Only ${outstanding} are still on the way for that line. You cannot receive ${entry.quantity}.`, [
        { path: "quantity", message: `Only ${outstanding} are still on the way.`, row },
      ]);
    }
    let receivedItemId = line.item_id;
    if (line.tracking === "stock") {
      receivedItemId = await destinationSupply(tx, actor, line, order.to_lab_id);
      await moveStock(tx, actor, receivedItemId, order.to_lab_id, "transfer_in", entry.quantity, `Received on ${ref}`);
    } else {
      if (entry.quantity !== line.quantity) {
        throw validation([{ path: "quantity", message: "An asset or group arrives whole. Receive all of it, or close the transfer to report it missing.", row }]);
      }
      await tx.execute(sql`update items set lab_id = ${order.to_lab_id}, transit_order_id = null where id = ${line.item_id}`);
      await tx.execute(sql`
        insert into transfers (item_id, from_lab_id, to_lab_id, quantity, note, actor_id)
        values (${line.item_id}, ${order.from_lab_id}, ${order.to_lab_id}, ${line.quantity}, ${ref}, ${actor.id})`);
    }
    await tx.execute(sql`
      update transfer_lines set received_quantity = received_quantity + ${entry.quantity}, received_item_id = ${receivedItemId}, received_by = ${actor.id}, received_at = now()
      where id = ${line.id}`);
    line.received_quantity += entry.quantity;
  }
  const open = [...lines.values()].some((line) => line.quantity - line.received_quantity - line.returned_quantity > 0);
  await tx.execute(sql`
    update transfer_orders set status = ${open ? "partially_received" : "received"}, completed_at = ${open ? sql`null` : sql`now()`} where id = ${order.id}`);
  await audit(tx, actor, "transfer.receive", { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref, lines: input.lines.length, complete: !open });
  return { transfer: await readTransfer(tx, order.id) };
}

// ---- transfer.close and transfer.cancel -------------------------------------

export type FinishInput = { id: string; expectedVersion: number; note: string };

export function parseFinish(payload: unknown): FinishInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseOrderRef(source, issues);
  const note = text(source.note);
  if (!note) issues.push({ path: "note", message: "Say what happened, for example Two boxes not delivered." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, note: note! };
}

/** Puts whatever has not arrived back on the source lab's books. Nothing is written off here. */
async function returnOutstanding(tx: Tx, actor: Actor, order: OrderState, reason: string): Promise<number> {
  let returned = 0;
  for (const line of await lockLines(tx, order.id)) {
    const outstanding = line.quantity - line.received_quantity - line.returned_quantity;
    if (outstanding <= 0) continue;
    returned += outstanding;
    if (line.tracking === "stock") await moveStock(tx, actor, line.item_id, order.from_lab_id, "transfer_in", outstanding, reason);
    else await tx.execute(sql`update items set transit_order_id = null where id = ${line.item_id}`);
    await tx.execute(sql`update transfer_lines set returned_quantity = returned_quantity + ${outstanding} where id = ${line.id}`);
  }
  return returned;
}

export async function runClose(tx: Tx, actor: Actor, input: FinishInput): Promise<{ transfer: TransferOrder }> {
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  await requireLabWrite(tx, actor, order.from_lab_id);
  const ref = `TR-${String(order.number).padStart(5, "0")}`;
  const returned = await returnOutstanding(tx, actor, order, `Not received on ${ref}: ${input.note}`);
  await tx.execute(sql`
    update transfer_orders set status = 'received', discrepancy = ${returned > 0}, close_note = ${input.note}, completed_at = now() where id = ${order.id}`);
  await audit(tx, actor, "transfer.close", { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref, notReceived: returned, note: input.note });
  return { transfer: await readTransfer(tx, order.id) };
}

export async function runCancel(tx: Tx, actor: Actor, input: FinishInput): Promise<{ transfer: TransferOrder }> {
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  await requireLabWrite(tx, actor, order.from_lab_id);
  if (order.status !== "in_transit") {
    throw conflict("PARTLY_RECEIVED", "Part of this transfer has already been received. Close it instead to report what did not arrive.");
  }
  const ref = `TR-${String(order.number).padStart(5, "0")}`;
  await returnOutstanding(tx, actor, order, `${ref} cancelled: ${input.note}`);
  await tx.execute(sql`update transfer_orders set status = 'cancelled', close_note = ${input.note}, completed_at = now() where id = ${order.id}`);
  await audit(tx, actor, "transfer.cancel", { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref, note: input.note });
  return { transfer: await readTransfer(tx, order.id) };
}