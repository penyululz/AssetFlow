/**
 * Procurement: asking for something to be bought, the decision, the order and the deliveries.
 *
 * Each step is a separate record of who did what and when. Receiving a part does not finish the repair
 * it was bought for and does not resolve an issue: those are recorded where they belong.
 */
import { notify } from "../attention";
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { isDate } from "@/lib/domain/weeks";
import { requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, forbidden, notFound, validation, type Issue as FieldIssue } from "../errors";
import { listPurchases, type Purchase } from "../purchases";
import { lockSupply, recordMovement } from "./stock";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const blank = (value: unknown) => value == null || value === "";
const text = (value: unknown, max = 500) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);
const OUT_OF_DATE = "The page is out of date. Reload and try again.";
const audit = (tx: Tx, actor: Actor, action: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'purchase', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
const one = async (tx: Tx, actor: Actor, id: string) => ({ purchase: (await listPurchases(tx, actor, { ids: [id] }))[0] as Purchase });

function parseRef(source: Record<string, unknown>, issues: FieldIssue[]) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That request no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
}

type Locked = { id: string; lab_id: string; item_id: string | null; quantity: number; approved_quantity: number | null; received_quantity: number; requester_id: string; status: Purchase["status"]; version: number };
async function lockRequest(tx: Tx, id: string, expectedVersion: number): Promise<Locked> {
  const found = rows<Locked>(
    await tx.execute(sql`select id, lab_id, item_id, quantity, approved_quantity, received_quantity, requester_id, status, version from purchase_requests where id = ${id} for update`),
  )[0];
  if (!found) throw notFound("That request no longer exists.");
  if (found.version !== expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this request. Review the latest version before saving again.");
  return found;
}

// ---- purchase.request -------------------------------------------------------

export type PurchaseRequestInput = { labId: string; description: string; itemId: string | null; quantity: number; unit: string | null; reason: string | null; issueId: string | null; workOrderId: string | null; neededBy: string | null };
export function parsePurchaseRequest(payload: unknown): PurchaseRequestInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const description = text(source.description, 300);
  if (!isUuid(source.labId)) issues.push({ path: "labId", message: "Choose the site it is for." });
  if (!description) issues.push({ path: "description", message: "Say what is needed." });
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 1 || (source.quantity as number) > 1_000_000) issues.push({ path: "quantity", message: "Enter how many are needed, 1 or more." });
  for (const field of ["itemId", "issueId", "workOrderId"] as const) {
    if (!blank(source[field]) && !isUuid(source[field])) issues.push({ path: field, message: "Choose from the list." });
  }
  if (!blank(source.neededBy) && !isDate(source.neededBy)) issues.push({ path: "neededBy", message: "Enter the date it is needed by." });
  if (issues.length) throw validation(issues);
  return {
    labId: source.labId as string, description: description!, itemId: isUuid(source.itemId) ? source.itemId : null, quantity: source.quantity as number,
    unit: text(source.unit, 40), reason: text(source.reason), issueId: isUuid(source.issueId) ? source.issueId : null,
    workOrderId: isUuid(source.workOrderId) ? source.workOrderId : null, neededBy: isDate(source.neededBy) ? source.neededBy : null,
  };
}

export async function runPurchaseRequest(tx: Tx, actor: Actor, input: PurchaseRequestInput) {
  await requireLabWrite(tx, actor, input.labId);
  const lab = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from labs where id = ${input.labId}`))[0];
  if (!lab || lab.archived) throw validation([{ path: "labId", message: "Choose a site that is in use." }]);
  let unit = input.unit;
  if (input.itemId) {
    const item = rows<{ lab_id: string; tracking: string; stock_unit: string | null; usable: boolean }>(
      await tx.execute(sql`select lab_id, tracking, stock_unit, (archived_at is null and lifecycle = 'active') as usable from items where id = ${input.itemId} for share`),
    )[0];
    // Deliveries can only be added automatically to a supply, which is counted by stock movements.
    if (!item || item.lab_id !== input.labId || item.tracking !== "stock" || !item.usable) throw validation([{ path: "itemId", message: "Choose a supply that is in use in this site." }]);
    unit ??= item.stock_unit;
  }
  // An issue or a work order can be named only if it belongs to the same lab.
  for (const [field, table, id] of [["issueId", sql`issues`, input.issueId], ["workOrderId", sql`work_orders`, input.workOrderId]] as const) {
    if (!id) continue;
    const linked = rows<{ lab_id: string }>(await tx.execute(sql`select i.lab_id from ${table} x join items i on i.id = x.item_id where x.id = ${id}`))[0];
    if (!linked || linked.lab_id !== input.labId) throw validation([{ path: field, message: "Choose one that belongs to this site." }]);
  }
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into purchase_requests (lab_id, description, item_id, quantity, unit, reason, issue_id, work_order_id, needed_by, requester_id)
      values (${input.labId}, ${input.description}, ${input.itemId}, ${input.quantity}, ${unit}, ${input.reason}, ${input.issueId}, ${input.workOrderId}, ${input.neededBy}, ${actor.id})
      returning id`),
  )[0]!;
  await audit(tx, actor, "purchase.request", created.id, input.labId, { description: input.description, quantity: input.quantity });
  return one(tx, actor, created.id);
}

// ---- purchase.decide --------------------------------------------------------

export type DecideInput = { id: string; expectedVersion: number; decision: "approved" | "rejected"; approvedQuantity: number | null; note: string | null };
export function parsePurchaseDecide(payload: unknown): DecideInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  const note = text(source.note);
  if (source.decision !== "approved" && source.decision !== "rejected") issues.push({ path: "decision", message: "Choose to approve or to reject." });
  if (source.decision === "rejected" && !note) issues.push({ path: "note", message: "Say why it is rejected." });
  if (!blank(source.approvedQuantity) && (!Number.isInteger(source.approvedQuantity) || (source.approvedQuantity as number) < 1)) issues.push({ path: "approvedQuantity", message: "Enter how many are approved, 1 or more." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, decision: source.decision as DecideInput["decision"], approvedQuantity: blank(source.approvedQuantity) ? null : (source.approvedQuantity as number), note };
}

/** An approver or administrator approves all or part of a request, or rejects it. Nobody decides their own request. */
export async function runPurchaseDecide(tx: Tx, actor: Actor, input: DecideInput) {
  if (actor.role !== "approver" && actor.role !== "administrator") throw forbidden("Only an approver or an administrator can decide a purchase request.");
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  if (request.status !== "requested") throw conflict("ALREADY_DECIDED", "This request has already been decided.");
  if (request.requester_id === actor.id && !actor.localWorkspace) throw forbidden("You made this request, so someone else must decide it.", "OWN_REQUEST");
  const approved = input.decision === "approved" ? (input.approvedQuantity ?? request.quantity) : null;
  if (approved !== null && approved > request.quantity) throw validation([{ path: "approvedQuantity", message: `Only ${request.quantity} were asked for.` }]);
  if (approved !== null && approved < request.quantity && !input.note) throw validation([{ path: "note", message: "Say why fewer than requested are approved." }]);
  await tx.execute(sql`
    update purchase_requests set status = ${input.decision}, approved_quantity = ${approved}, decided_by = ${actor.id}, decided_at = now(), decision_note = ${input.note}
    where id = ${request.id}`);
  await notify(tx, actor, request.requester_id, "purchase", input.decision === "approved" ? `Your purchase request was approved${approved! < request.quantity ? ` for ${approved} of ${request.quantity}` : ""}.` : `Your purchase request was rejected: ${input.note}`, "/purchases", `purchase-decide:${request.id}`);
  await audit(tx, actor, "purchase.decide", request.id, request.lab_id, { decision: input.decision, approved, of: request.quantity });
  return one(tx, actor, request.id);
}

// ---- purchase.order ---------------------------------------------------------

export type OrderInput = { id: string; expectedVersion: number; supplier: string; orderReference: string | null; expectedDate: string | null; unitCostMinor: number | null; currency: string | null; ownerId: string | null };
export function parsePurchaseOrder(payload: unknown): OrderInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  const supplier = text(source.supplier, 160);
  if (!supplier) issues.push({ path: "supplier", message: "Say who it was ordered from." });
  if (!blank(source.expectedDate) && !isDate(source.expectedDate)) issues.push({ path: "expectedDate", message: "Enter the date it is expected." });
  if (!blank(source.ownerId) && !isUuid(source.ownerId)) issues.push({ path: "ownerId", message: "Choose a person from the list." });
  let unitCostMinor: number | null = null;
  let currency: string | null = null;
  if (!blank(source.unitCost)) {
    const amount = String(source.unitCost).trim();
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount)) issues.push({ path: "unitCost", message: "Enter the price of one as a number, for example 45 or 45.90." });
    else {
      const [whole, cents = ""] = amount.split(".");
      unitCostMinor = Number(whole) * 100 + Number(cents.padEnd(2, "0"));
    }
    currency = typeof source.currency === "string" ? source.currency.trim().toUpperCase() : "";
    if (!/^[A-Z]{3}$/.test(currency)) issues.push({ path: "currency", message: "Give the currency as three letters, for example MYR." });
  }
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, supplier: supplier!, orderReference: text(source.orderReference, 160), expectedDate: isDate(source.expectedDate) ? source.expectedDate : null, unitCostMinor, currency: unitCostMinor === null ? null : currency, ownerId: isUuid(source.ownerId) ? source.ownerId : null };
}

/** Records that an approved request has been ordered: from whom, under which reference, at what price, and when it is expected. */
export async function runPurchaseOrder(tx: Tx, actor: Actor, input: OrderInput) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  await requireLabWrite(tx, actor, request.lab_id);
  if (request.status !== "approved") throw conflict("NOT_APPROVED", request.status === "requested" ? "This request has not been approved yet." : "This request is not waiting to be ordered.");
  if (input.ownerId) {
    const owner = rows<{ active: boolean }>(await tx.execute(sql`select active from users where id = ${input.ownerId}`))[0];
    if (!owner?.active) throw validation([{ path: "ownerId", message: "Choose a person who can sign in." }]);
  }
  await tx.execute(sql`
    update purchase_requests set status = 'ordered', supplier = ${input.supplier}, order_reference = ${input.orderReference}, expected_date = ${input.expectedDate},
      unit_cost_minor = ${input.unitCostMinor}, currency = ${input.currency}, owner_id = ${input.ownerId ?? actor.id}, ordered_at = now()
    where id = ${request.id}`);
  await audit(tx, actor, "purchase.order", request.id, request.lab_id, { supplier: input.supplier, orderReference: input.orderReference });
  return one(tx, actor, request.id);
}

// ---- purchase.receive -------------------------------------------------------

export type ReceiveInput = { id: string; expectedVersion: number; quantity: number; note: string | null };
export function parsePurchaseReceive(payload: unknown): ReceiveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many arrived, 1 or more." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, quantity: source.quantity as number, note: text(source.note) };
}

/**
 * Records a delivery, in whole or in part. When the request names a supply, the delivery is added to that
 * supply's stock by an ordinary stock movement in the same transaction, so it is counted exactly once
 * however often the save is retried.
 */
export async function runPurchaseReceive(tx: Tx, actor: Actor, input: ReceiveInput) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  await requireLabWrite(tx, actor, request.lab_id);
  if (request.status !== "ordered" && request.status !== "partly_received") {
    throw conflict("NOT_ORDERED", request.status === "received" ? "Everything on this request has already been received." : "This request has not been ordered, so nothing can be received against it.");
  }
  const outstanding = request.approved_quantity! - request.received_quantity;
  if (input.quantity > outstanding) throw conflict("OVER_RECEIPT", `Only ${outstanding} more ${outstanding === 1 ? "is" : "are"} expected on this request.`, [{ path: "quantity", message: `Only ${outstanding} outstanding.` }]);
  let addedToStock = false;
  if (request.item_id) {
    const supply = await lockSupply(tx, actor, request.item_id);
    // The request is for one lab. If the supply it names has since moved to another, the delivery is not quietly
    // added to that other lab's stock: someone must decide where it goes.
    if (supply.lab_id !== request.lab_id) {
      throw conflict("SUPPLY_MOVED", "The supply this request names is now in another site, so the delivery cannot be added to its stock. Cancel this request and raise one for the site that should receive it, or move the supply back.");
    }
    await recordMovement(tx, actor, request.item_id, request.lab_id, "receive", input.quantity, supply.quantity + input.quantity, `Delivery on purchase request${input.note ? `: ${input.note}` : ""}`);
    addedToStock = true;
  }
  await tx.execute(sql`insert into purchase_receipts (request_id, quantity, received_by, note, added_to_stock) values (${request.id}, ${input.quantity}, ${actor.id}, ${input.note}, ${addedToStock})`);
  const received = request.received_quantity + input.quantity;
  await tx.execute(sql`update purchase_requests set received_quantity = ${received}, status = ${received === request.approved_quantity ? "received" : "partly_received"} where id = ${request.id}`);
  if (received === request.approved_quantity) await notify(tx, actor, request.requester_id, "purchase", "Everything on your purchase request has been delivered.", "/purchases", `purchase-received:${request.id}`);
  await audit(tx, actor, "purchase.receive", request.id, request.lab_id, { quantity: input.quantity, received, addedToStock });
  return one(tx, actor, request.id);
}

// ---- purchase.cancel --------------------------------------------------------

export type CancelInput = { id: string; expectedVersion: number; note: string };
export function parsePurchaseCancel(payload: unknown): CancelInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  const note = text(source.note);
  if (!note) issues.push({ path: "note", message: "Say why it is being cancelled." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, note: note! };
}

/** Cancels what is still outstanding. What has already been delivered stays received. */
export async function runPurchaseCancel(tx: Tx, actor: Actor, input: CancelInput) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  if (request.requester_id !== actor.id) await requireLabWrite(tx, actor, request.lab_id);
  if (request.status === "received" || request.status === "rejected" || request.status === "cancelled") throw conflict("ALREADY_CLOSED", "This request is already closed.");
  await tx.execute(sql`update purchase_requests set status = 'cancelled', close_note = ${input.note} where id = ${request.id}`);
  await audit(tx, actor, "purchase.cancel", request.id, request.lab_id, { note: input.note, received: request.received_quantity });
  return one(tx, actor, request.id);
}
