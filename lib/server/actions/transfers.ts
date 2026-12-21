import { partsGuard, requireNoSeats } from "../guards";
import { copyAttachments } from "../assets/item-attachments";
/**
 * Transfers between labs.
 *
 * Quantity accounting (one model for assets, groups and supplies):
 *   dispatched = received + confirmed returned + written off + unresolved
 * - Dispatch takes the units out of the source: a supply's balance and a partly sent group's quantity
 *   go down; an asset or a whole group stays on the source's records but is flagged in transit.
 * - Units count at the destination only when someone there receives them.
 * - Closing a transfer is paperwork. It never puts unexplained units back as available stock:
 *   whatever is not received stays unresolved until someone records, with a reason, that it was
 *   returned, never dispatched, received later, or written off as lost.
 */
import { requireDetached } from "./parts";
import { reservableUnits, OPEN_END } from "../movements/reservations";
import { todayIn } from "@/lib/domain/weeks";
import { requireNotCheckedOut } from "../movements/checkouts";
import { sql } from "drizzle-orm";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, forbidden, notFound, validation, type Issue } from "../errors";
import { readTransfer, type TransferOrder } from "../movements/transfers";
import { allocateTag } from "./item-create";
import { inTransit, versionConflict } from "./item-edit";
import { insufficient } from "./stock";
import { isUuid } from "../query-helpers";

const text = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 300) || null : null);
const refOf = (number: number) => `TR-${String(number).padStart(5, "0")}`;

async function moveStock(tx: Tx, actor: Actor, itemId: string, labId: string, kind: "transfer_out" | "transfer_in", delta: number, note: string) {
  const updated = rows<{ quantity: number }>(await tx.execute(sql`update items set quantity = quantity + ${delta} where id = ${itemId} returning quantity`))[0]!;
  await tx.execute(sql`
    insert into stock_movements (item_id, kind, delta, balance_after, note, actor_id) values (${itemId}, ${kind}, ${delta}, ${updated.quantity}, ${note}, ${actor.id})`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, ${`stock.${kind}`}, 'item', ${itemId}, ${labId}, ${JSON.stringify({ delta, balance: updated.quantity, note })}::jsonb)`);
}

/** Changes a grouped record's count as part of a split or its reversal, with history on the item. */
async function moveGroup(tx: Tx, actor: Actor, itemId: string, labId: string, delta: number, note: string) {
  const updated = rows<{ quantity: number }>(await tx.execute(sql`update items set quantity = quantity + ${delta} where id = ${itemId} returning quantity`))[0]!;
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, ${delta < 0 ? "item.splitOut" : "item.splitIn"}, 'item', ${itemId}, ${labId}, ${JSON.stringify({ delta, quantity: updated.quantity, note })}::jsonb)`);
}

async function audit(tx: Tx, actor: Actor, action: string, order: { id: string; from: string; to: string }, detail: Record<string, unknown>) {
  for (const labId of [order.from, order.to]) {
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, ${action}, 'transfer', ${order.id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
  }
}

// ---- transfer.dispatch ------------------------------------------------------

export type DispatchInput = { fromLabId: string; toLabId: string; note: string | null; lines: { itemId: string; quantity: number | null; expectedVersion: number }[] };

export function parseDispatch(payload: unknown): DispatchInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.fromLabId)) issues.push({ path: "fromLabId", message: "Choose the site the items are leaving." });
  if (!isUuid(source.toLabId)) issues.push({ path: "toLabId", message: "Choose the site the items are going to." });
  else if (source.toLabId === source.fromLabId) issues.push({ path: "toLabId", message: "Choose a different site to send to." });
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
    // What is sent is what the sender was looking at: a line carries the version of the item as it was shown.
    if (!Number.isInteger(line.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again.", row });
    return { itemId: String(line.itemId), quantity, expectedVersion: Number(line.expectedVersion) };
  });
  if (issues.length) throw validation(issues);
  return { fromLabId: source.fromLabId as string, toLabId: source.toLabId as string, note: text(source.note), lines };
}

type ItemState = { version: number; id: string; lab_id: string; tracking: string; quantity: number; stock_unit: string | null; tag: string; archived: boolean; lifecycle: string; in_transit: boolean };

export async function runDispatch(tx: Tx, actor: Actor, input: DispatchInput): Promise<{ transfer: TransferOrder }> {
  await partsGuard(tx); // before any item lock: parts travel with what they are fitted in
  const target = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from labs where id = ${input.toLabId}`))[0];
  if (!target || target.archived) throw validation([{ path: "toLabId", message: "Choose a site that is in use." }]);

  // Items are locked in one fixed order, so two transfers that share items cannot deadlock.
  const ids = input.lines.map((line) => line.itemId).sort();
  const states = new Map(
    rows<ItemState>(
      await tx.execute(sql`
        select version, id, lab_id, tracking, quantity, stock_unit, tag, archived_at is not null as archived, lifecycle, transit_order_id is not null as in_transit
        from items where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) order by id for update`),
    ).map((item) => [item.id, item]),
  );
  const issues: Issue[] = [];
  input.lines.forEach((line, row) => {
    const item = states.get(line.itemId);
    if (!item || item.lab_id !== input.fromLabId || item.archived) issues.push({ path: "itemId", message: "This item is not at the site it is being sent from.", row });
    else if (item.tracking === "stock" && line.quantity === null) issues.push({ path: "quantity", message: "Enter how many to send.", row });
    else if (item.tracking === "individual" && line.quantity !== null && line.quantity !== 1) issues.push({ path: "quantity", message: "This is one individual asset.", row });
  });
  if (issues.length) throw validation(issues);
  // Nothing is written unless every item is still exactly as the sender saw it (its count included).
  for (const line of input.lines) {
    const item = states.get(line.itemId)!;
    if (item.version !== line.expectedVersion) throw conflict("VERSION_CONFLICT", `${item.tag} has changed since you chose it. Review the items again before sending.`);
  }
  for (const line of input.lines) {
    const item = states.get(line.itemId)!;
    if (item.in_transit) throw inTransit();
    if (item.lifecycle !== "active") throw conflict("NOT_ACTIVE", `${item.tag} is retired, lost or disposed of and cannot be sent.`);
    if (item.tracking === "stock" && line.quantity! > item.quantity) throw insufficient(item.quantity, item.stock_unit ?? "units", line.quantity!, "send");
    // Units in someone's hands cannot be sent to another lab.
    if (item.tracking !== "stock") await requireNotCheckedOut(tx, item, item.tracking === "individual" ? 1 : (line.quantity ?? item.quantity));
    if (item.tracking !== "stock" && (line.quantity ?? item.quantity) <= item.quantity &&
        (line.quantity ?? item.quantity) > await reservableUnits(tx,item,{from:todayIn(),until:OPEN_END})) {
      throw conflict("HELD_UNITS","Some units are reserved or unavailable. Review the quantity before sending.");
    }
    // A fitted item travels with what it is fitted in; it is not sent as a line of its own.
    await requireDetached(tx, item.id, "sent");
    if (item.tracking !== "stock") await requireNoSeats(tx, item.id);
    if (item.tracking === "group" && (line.quantity ?? item.quantity) > item.quantity) {
      throw conflict("INSUFFICIENT_QUANTITY", `${item.tag} has ${item.quantity} units. You cannot send ${line.quantity}.`, [
        { path: "quantity", message: `Only ${item.quantity} units are in this group.` },
      ]);
    }
  }

  const order = rows<{ id: string; number: number }>(
    await tx.execute(sql`
      insert into transfer_orders (from_lab_id, to_lab_id, note, created_by) values (${input.fromLabId}, ${input.toLabId}, ${input.note}, ${actor.id})
      returning id, number`),
  )[0]!;
  const ref = refOf(order.number);
  for (const line of input.lines) {
    const item = states.get(line.itemId)!;
    const quantity = item.tracking === "individual" ? 1 : (line.quantity ?? item.quantity);
    const split = item.tracking === "group" && quantity < item.quantity;
    await tx.execute(sql`insert into transfer_lines (order_id, item_id, quantity, split) values (${order.id}, ${item.id}, ${quantity}, ${split})`);
    if (item.tracking === "stock") await moveStock(tx, actor, item.id, input.fromLabId, "transfer_out", -quantity, `Sent on ${ref}`);
    else if (split) await moveGroup(tx, actor, item.id, input.fromLabId, -quantity, `Sent on ${ref}`);
    else await tx.execute(sql`update items set transit_order_id = ${order.id} where id = ${item.id}`);
  }
  await audit(tx, actor, "transfer.dispatch", { id: order.id, from: input.fromLabId, to: input.toLabId }, { ref, lines: input.lines.length });
  return { transfer: await readTransfer(tx, order.id) };
}

// ---- shared: lock an order that still has something to account for ----------

type OrderState = { id: string; number: number; from_lab_id: string; to_lab_id: string; status: string; version: number };
type LineState = {
  id: string;
  item_id: string;
  quantity: number;
  received_quantity: number;
  returned_quantity: number;
  written_off_quantity: number;
  split: boolean;
  received_item_id: string | null;
  tracking: string;
  kind: string;
  name_id: string;
  stock_unit: string | null;
  model: string | null;
};
const unresolvedOf = (line: LineState) => line.quantity - line.received_quantity - line.returned_quantity - line.written_off_quantity;

async function lockOrder(tx: Tx, id: string, expectedVersion: number): Promise<OrderState> {
  const order = rows<OrderState>(await tx.execute(sql`select id, number, from_lab_id, to_lab_id, status, version from transfer_orders where id = ${id} for update`))[0];
  if (!order) throw notFound("That transfer no longer exists.");
  if (order.version !== expectedVersion) throw versionConflict("transfer");
  if (order.status === "received" || order.status === "cancelled") throw conflict("TRANSFER_CLOSED", "This transfer is finished and fully accounted for.");
  return order;
}

const lockLines = async (tx: Tx, orderId: string) =>
  rows<LineState>(
    await tx.execute(sql`
      select l.id, l.item_id, l.quantity, l.received_quantity, l.returned_quantity, l.written_off_quantity, l.split, l.received_item_id,
        i.tracking, i.kind, i.name_id, i.stock_unit, i.model
      from transfer_lines l join items i on i.id = l.item_id where l.order_id = ${orderId} order by l.id for update of l`),
  );

/** Sets the header from what the lines now say. An order with nothing unresolved is reconciled. */
async function settle(tx: Tx, order: OrderState, lines: LineState[], closing: boolean) {
  const open = lines.some((line) => unresolvedOf(line) > 0);
  const closed = closing || order.status === "closed_unresolved";
  const status = !open ? "received" : closed ? "closed_unresolved" : lines.some((line) => line.received_quantity > 0) ? "partially_received" : "in_transit";
  await tx.execute(sql`update transfer_orders set status = ${status}, completed_at = ${open ? sql`null` : sql`now()`} where id = ${order.id}`);
}

function parseOrderRef(source: Record<string, unknown>, issues: Issue[]) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That transfer no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
}

// ---- transfer.receive -------------------------------------------------------

export type ReceiveInput = { id: string; expectedVersion: number; resolutionNote?:string; lines: { lineId: string; quantity: number }[] };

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
  const resolutionNote=text(source.resolutionNote);
  if(source.resolutionNote!==undefined&&(!resolutionNote||lines.length!==1)){
    throw validation([{path:"resolutionNote",message:"Choose one line and explain where it was found."}]);
  }
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, lines, ...(resolutionNote?{resolutionNote}:{}) };
}

/** The product type of the record a line was sent from, so the new record's tag uses that type's prefix. */
const sourceType = async (tx: Tx, itemId: string) => rows<{ id: string | null }>(await tx.execute(sql`select product_type_id as id from items where id = ${itemId}`))[0]?.id ?? null;

/** The destination lab's stock record for this supply, created with its own tag the first time. */
async function destinationSupply(tx: Tx, actor: Actor, line: LineState, toLabId: string): Promise<string> {
  const existing = rows<{ id: string }>(
    await tx.execute(sql`
      select id from items where lab_id = ${toLabId} and name_id = ${line.name_id} and tracking = 'stock' and stock_unit is not distinct from ${line.stock_unit}
        and archived_at is null and lifecycle = 'active' order by created_at limit 1 for update`),
  )[0];
  if (existing) return existing.id;
  const lab = rows<{ code: string }>(await tx.execute(sql`select code from labs where id = ${toLabId}`))[0]!;
  const tag = await allocateTag(tx, toLabId, lab.code, "supply", await sourceType(tx, line.item_id));
  const made = rows<{ id: string }>(
    await tx.execute(sql`
      insert into items (lab_id, name_id, kind, tracking, quantity, stock_unit, tag, brand, model, product_type_id, person_id, split_from_item_id, created_by)
      select ${toLabId}, s.name_id, 'supply', 'stock', 0, s.stock_unit, ${tag}, s.brand, s.model, s.product_type_id, s.person_id, s.id, ${actor.id}
      from items s where s.id = ${line.item_id} returning id`),
  )[0]!.id;
  await copyAttachments(tx, actor, line.item_id, made);
  return made;
}

/**
 * The destination record for part of a group. One record per transfer line: later part-deliveries
 * of the same line top it up. It gets its own tag and remembers which record it was split from.
 * It is never merged into another group just because the names match.
 */
async function destinationGroup(tx: Tx, actor: Actor, line: LineState, order: OrderState, quantity: number): Promise<string> {
  if (line.received_item_id) {
    // Top up the record made by the earlier delivery only if it is still a usable group in the destination lab.
    // If it has since been moved, archived, retired or sent on, these units get a new record here instead.
    const earlier = rows<{ ok: boolean }>(
      await tx.execute(sql`
        select (lab_id = ${order.to_lab_id} and archived_at is null and lifecycle = 'active' and transit_order_id is null and tracking = 'group') as ok
        from items where id = ${line.received_item_id} for update`),
    )[0];
    if (earlier?.ok) {
      await moveGroup(tx, actor, line.received_item_id, order.to_lab_id, quantity, `Received on ${refOf(order.number)}`);
      return line.received_item_id;
    }
  }
  const lab = rows<{ code: string }>(await tx.execute(sql`select code from labs where id = ${order.to_lab_id}`))[0]!;
  const tag = await allocateTag(tx, order.to_lab_id, lab.code, line.kind as "equipment" | "tool", await sourceType(tx, line.item_id));
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into items (lab_id, name_id, kind, tracking, quantity, tag, brand, model, product_type_id, person_id, purchase_date,
        purchase_supplier, purchase_reference, invoice_number, unit_cost_minor, currency, warranty_provider, warranty_start, warranty_end, warranty_reference, warranty_notes, teaching_use, core_role, specs, split_from_item_id, created_by)
      select ${order.to_lab_id}, s.name_id, s.kind, 'group', ${quantity}, ${tag}, s.brand, s.model, s.product_type_id, s.person_id, s.purchase_date,
        s.purchase_supplier, s.purchase_reference, s.invoice_number, s.unit_cost_minor, s.currency, s.warranty_provider, s.warranty_start, s.warranty_end, s.warranty_reference, s.warranty_notes, s.teaching_use, s.core_role, s.specs, s.id, ${actor.id}
      from items s where s.id = ${line.item_id} returning id`),
  )[0]!;
  await copyAttachments(tx, actor, line.item_id, created.id);
  // Copied: what describes the product. Not copied: serial, IP and AnyDesk (they identify one unit), location and notes (they belong to the place).
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.splitCreate', 'item', ${created.id}, ${order.to_lab_id}, ${JSON.stringify({ tag, quantity, from: line.item_id, transfer: refOf(order.number) })}::jsonb)`);
  return created.id;
}

export async function runReceive(tx: Tx, actor: Actor, input: ReceiveInput): Promise<{ transfer: TransferOrder }> {
  await partsGuard(tx);
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  const all = await lockLines(tx, order.id);
  const lines = new Map(all.map((line) => [line.id, line]));
  const ref = refOf(order.number);
  for (const [row, entry] of input.lines.entries()) {
    const line = lines.get(entry.lineId);
    if (!line) throw validation([{ path: "lineId", message: "That line is not part of this transfer.", row }]);
    const outstanding = unresolvedOf(line);
    if (entry.quantity > outstanding) {
      throw conflict("OVER_RECEIPT", `Only ${outstanding} are still unaccounted for on that line. You cannot receive ${entry.quantity}.`, [
        { path: "quantity", message: `Only ${outstanding} are still unaccounted for.`, row },
      ]);
    }
    let receivedItemId = line.item_id;
    if (line.tracking === "stock") {
      receivedItemId = await destinationSupply(tx, actor, line, order.to_lab_id);
      await moveStock(tx, actor, receivedItemId, order.to_lab_id, "transfer_in", entry.quantity, `Received on ${ref}`);
    } else if (line.split) {
      receivedItemId = await destinationGroup(tx, actor, line, order, entry.quantity);
      line.received_item_id = receivedItemId;
    } else {
      if (entry.quantity !== line.quantity) {
        throw validation([{ path: "quantity", message: "This arrives whole. Receive all of it, or record what happened to it.", row }]);
      }
      await tx.execute(sql`update items set lab_id = ${order.to_lab_id}, transit_order_id = null where id = ${line.item_id}`);
      await tx.execute(sql`
        insert into transfers (item_id, from_lab_id, to_lab_id, quantity, note, actor_id)
        values (${line.item_id}, ${order.from_lab_id}, ${order.to_lab_id}, ${line.quantity}, ${ref}, ${actor.id})`);
    }
    await tx.execute(sql`
      update transfer_lines set received_quantity = received_quantity + ${entry.quantity}, received_item_id = ${receivedItemId}, received_by = ${actor.id}, received_at = now()
      where id = ${line.id}`);
    if(input.resolutionNote){
      await tx.execute(sql`
        insert into transfer_resolutions (order_id,line_id,kind,quantity,note,actor_id)
        values (${order.id},${line.id},'found_at_destination',${entry.quantity},${input.resolutionNote},${actor.id})`);
    }
    line.received_quantity += entry.quantity;
  }
  await settle(tx, order, all, false);
  await audit(tx, actor, "transfer.receive", { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref, lines: input.lines.length });
  return { transfer: await readTransfer(tx, order.id) };
}

// ---- putting units back on the source's records (only with a stated reason) --

async function backToSource(tx: Tx, actor: Actor, order: OrderState, line: LineState, quantity: number, note: string) {
  if (line.tracking === "stock" || line.split) {
    // The units rejoin the record they left. If that record has since left the sending lab or gone out of use,
    // adding to it would put stock in the wrong place, so the return is refused and the units stay unaccounted for.
    const source = rows<{ ok: boolean }>(
      await tx.execute(sql`
        select (lab_id = ${order.from_lab_id} and archived_at is null and lifecycle = 'active' and transit_order_id is null) as ok
        from items where id = ${line.item_id} for update`),
    )[0];
    if (!source?.ok) {
      throw conflict("SOURCE_MOVED", "The record these units came from is no longer at the sending site, or is no longer in use. Restore or return that record first; the units stay unaccounted for until then.");
    }
  }
  if (line.tracking === "stock") await moveStock(tx, actor, line.item_id, order.from_lab_id, "transfer_in", quantity, note);
  else if (line.split) await moveGroup(tx, actor, line.item_id, order.from_lab_id, quantity, note);
  else await tx.execute(sql`update items set transit_order_id = null where id = ${line.item_id}`);
  await tx.execute(sql`update transfer_lines set returned_quantity = returned_quantity + ${quantity} where id = ${line.id}`);
  line.returned_quantity += quantity;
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

/** Closes the paperwork. Units that have not arrived are NOT returned to anyone's stock: they stay unresolved. */
export async function runClose(tx: Tx, actor: Actor, input: FinishInput): Promise<{ transfer: TransferOrder }> {
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  if (order.status === "closed_unresolved") throw conflict("ALREADY_CLOSED", "This transfer is already closed. Resolve what is still unaccounted for.");
  const lines = await lockLines(tx, order.id);
  const unresolved = lines.reduce((sum, line) => sum + unresolvedOf(line), 0);
  await tx.execute(sql`update transfer_orders set discrepancy = ${unresolved > 0}, close_note = ${input.note} where id = ${order.id}`);
  await settle(tx, order, lines, true);
  await audit(tx, actor, "transfer.close", { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref: refOf(order.number), unresolved, note: input.note });
  return { transfer: await readTransfer(tx, order.id) };
}

/**
 * Cancels a transfer nothing has been received from. This is a statement that the goods never left:
 * each line is recorded as "never dispatched" with the reason given, and returns to the source's records.
 */
export async function runCancel(tx: Tx, actor: Actor, input: FinishInput): Promise<{ transfer: TransferOrder }> {
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  if (order.status !== "in_transit") {
    throw conflict("PARTLY_RECEIVED", "Part of this transfer has been received or it is already closed. Record what happened to each remaining line instead.");
  }
  const ref = refOf(order.number);
  for (const line of await lockLines(tx, order.id)) {
    const quantity = unresolvedOf(line);
    if (quantity <= 0) continue;
    await backToSource(tx, actor, order, line, quantity, `${ref} cancelled, never dispatched: ${input.note}`);
    await tx.execute(sql`
      insert into transfer_resolutions (order_id, line_id, kind, quantity, note, actor_id) values (${order.id}, ${line.id}, 'never_dispatched', ${quantity}, ${input.note}, ${actor.id})`);
  }
  await tx.execute(sql`update transfer_orders set status = 'cancelled', close_note = ${input.note}, completed_at = now() where id = ${order.id}`);
  await audit(tx, actor, "transfer.cancel", { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref, note: input.note });
  return { transfer: await readTransfer(tx, order.id) };
}

// ---- transfer.resolve -------------------------------------------------------

export const RESOLUTIONS = ["returned_to_sender", "never_dispatched", "written_off", "reported_lost"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];
export type ResolveInput = { id: string; expectedVersion: number; lineId: string; kind: Resolution; quantity: number; note: string };

export function parseResolve(payload: unknown): ResolveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  parseOrderRef(source, issues);
  if (!isUuid(source.lineId)) issues.push({ path: "lineId", message: "Choose the line this is about." });
  if (!RESOLUTIONS.includes(source.kind as Resolution)) issues.push({ path: "kind", message: "Choose what happened to these units." });
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter a whole number of 1 or more." });
  const note = text(source.note);
  if (!note) issues.push({ path: "note", message: "Say how you know, for example Counted back into the store by Farah, 08-Oct." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, lineId: source.lineId as string, kind: source.kind as Resolution, quantity: source.quantity as number, note: note! };
}

/**
 * Accounts for units that did not arrive, with the evidence stated.
 * - returned_to_sender / never_dispatched: back on the source lab's records.
 * - reported_lost: a recorded report; quantities stay unresolved until a write-off is decided.
 * - written_off: a confirmed loss. The units leave the organisation's books.
 * Units received later are recorded with transfer.receive, which stays available after closing.
 */
export async function runResolve(tx: Tx, actor: Actor, input: ResolveInput): Promise<{ transfer: TransferOrder }> {
  const order = await lockOrder(tx, input.id, input.expectedVersion);
  const lines = await lockLines(tx, order.id);
  const line = lines.find((entry) => entry.id === input.lineId);
  if (!line) throw validation([{ path: "lineId", message: "That line is not part of this transfer." }]);
  const unresolved = unresolvedOf(line);
  if (input.quantity > unresolved) {
    throw conflict("OVER_RESOLUTION", `Only ${unresolved} are still unaccounted for on that line.`, [{ path: "quantity", message: `Only ${unresolved} are still unaccounted for.` }]);
  }
  if (!line.split && line.tracking !== "stock" && input.kind !== "reported_lost" && input.quantity !== line.quantity) {
    throw validation([{ path: "quantity", message: "This item is accounted for whole." }]);
  }
  const ref = refOf(order.number);
  if (input.kind === "returned_to_sender" || input.kind === "never_dispatched") {
    await backToSource(tx, actor, order, line, input.quantity, `${input.kind === "returned_to_sender" ? "Returned" : "Never dispatched"} on ${ref}: ${input.note}`);
  } else if (input.kind === "written_off") {
    await tx.execute(sql`update transfer_lines set written_off_quantity = written_off_quantity + ${input.quantity} where id = ${line.id}`);
    line.written_off_quantity += input.quantity;
    if (!line.split && line.tracking !== "stock") {
      // The record and its history stay; it is marked lost and released from the transfer.
      await tx.execute(sql`
        update items set lifecycle = 'lost', retired_at = now(), retire_reason = ${`Lost on ${ref}: ${input.note}`}, transit_order_id = null where id = ${line.item_id}`);
    }
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, 'item.writeOff', 'item', ${line.item_id}, ${order.from_lab_id}, ${JSON.stringify({ quantity: input.quantity, transfer: ref, note: input.note })}::jsonb)`);
  }
  await tx.execute(sql`
    insert into transfer_resolutions (order_id, line_id, kind, quantity, note, actor_id) values (${order.id}, ${line.id}, ${input.kind}, ${input.quantity}, ${input.note}, ${actor.id})`);
  await tx.execute(sql`update transfer_orders set discrepancy = true where id = ${order.id}`);
  await settle(tx, order, lines, false);
  await audit(tx, actor, `transfer.${input.kind}`, { id: order.id, from: order.from_lab_id, to: order.to_lab_id }, { ref, quantity: input.quantity, note: input.note });
  return { transfer: await readTransfer(tx, order.id) };
}
