/**
 * Procurement: asking for something to be bought, the decision, the order and the deliveries.
 *
 * Each step is a separate record of who did what and when. Receiving a part does not finish the repair
 * it was bought for and does not resolve an issue: those are recorded where they belong.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { parsePrice, warrantyColumns, warrantySchema } from "./acquisition";
import { fieldIssues, parseItemCreate, runItemCreate } from "./item-create";
import { parseBatchCreate, runBatchCreate } from "./batch";
import { supplierName } from "../purchasing/suppliers";
import { tidyName } from "@/lib/domain/names";
import { isDate, todayIn } from "@/lib/domain/weeks";
import { timeZone } from "@/lib/domain/zone";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue as FieldIssue } from "../errors";
import { listPurchases, type Purchase } from "../purchasing/purchases";
import { lockSupply, recordMovement } from "./stock";
import { isUuid, uuids } from "../query-helpers";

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

export type PurchaseRequestInput = { labId: string; description: string; itemId: string | null; quantity: number; unit: string | null; reason: string | null; issueId: string | null; workOrderId: string | null; neededBy: string | null; estimateMinor?: number | null; estimateCurrency?: string | null };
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
  const priceIssues: FieldIssue[] = [];
  const estimate = parsePrice({ unitCost: source.estimatedCost, currency: source.currency }, priceIssues);
  for (const issue of priceIssues) issues.push(issue.path === "unitCost" ? { path: "estimatedCost", message: "Enter the estimated cost as a number, for example 45 or 45.90." } : issue);
  if (issues.length) throw validation(issues);
  return {
    labId: source.labId as string, description: description!, itemId: isUuid(source.itemId) ? source.itemId : null, quantity: source.quantity as number,
    unit: text(source.unit, 40), reason: text(source.reason), issueId: isUuid(source.issueId) ? source.issueId : null,
    workOrderId: isUuid(source.workOrderId) ? source.workOrderId : null, neededBy: isDate(source.neededBy) ? source.neededBy : null,
    estimateMinor: estimate.unitCostMinor, estimateCurrency: estimate.currency,
  };
}

export async function runPurchaseRequest(tx: Tx, actor: Actor, input: PurchaseRequestInput) {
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
    const linked = rows<{ lab_id: string }>(await tx.execute(sql`select i.lab_id from ${table} x join items i on i.id = x.item_id where x.id = ${id} for share of x,i`))[0];
    if (!linked || linked.lab_id !== input.labId) throw validation([{ path: field, message: "Choose one that belongs to this site." }]);
  }
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into purchase_requests (lab_id, description, item_id, quantity, unit, reason, issue_id, work_order_id, needed_by, requester_id, estimate_minor, estimate_currency)
      values (${input.labId}, ${input.description}, ${input.itemId}, ${input.quantity}, ${unit}, ${input.reason}, ${input.issueId}, ${input.workOrderId}, ${input.neededBy}, ${actor.id}, ${input.estimateMinor ?? null}, ${input.estimateCurrency ?? null})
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

/** Approves all or part of a request, or rejects it. */
export async function runPurchaseDecide(tx: Tx, actor: Actor, input: DecideInput) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  if (request.status !== "requested") throw conflict("ALREADY_DECIDED", "This request has already been decided.");
  const approved = input.decision === "approved" ? (input.approvedQuantity ?? request.quantity) : null;
  if (approved !== null && approved > request.quantity) throw validation([{ path: "approvedQuantity", message: `Only ${request.quantity} were asked for.` }]);
  if (approved !== null && approved < request.quantity && !input.note) throw validation([{ path: "note", message: "Say why fewer than requested are approved." }]);
  await tx.execute(sql`
    update purchase_requests set status = ${input.decision}, approved_quantity = ${approved}, decided_by = ${actor.id}, decided_at = now(), decision_note = ${input.note}
    where id = ${request.id}`);
  await audit(tx, actor, "purchase.decide", request.id, request.lab_id, { decision: input.decision, approved, of: request.quantity });
  return one(tx, actor, request.id);
}

// ---- purchase.order ---------------------------------------------------------

export type OrderInput = { id: string; expectedVersion: number; supplierId: string | null; supplier: string | null; orderReference: string | null; expectedDate: string | null; unitCostMinor: number | null; currency: string | null; orderDate?: string | null };
export function parsePurchaseOrder(payload: unknown): OrderInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  const supplier = text(source.supplier, 160);
  const supplierId = isUuid(source.supplierId) ? source.supplierId : null;
  if (!blank(source.supplierId) && !supplierId) issues.push({ path: "supplierId", message: "Choose a saved supplier." });
  if (!supplier && !supplierId) issues.push({ path: "supplier", message: "Say who it was ordered from." });
  if (!blank(source.expectedDate) && !isDate(source.expectedDate)) issues.push({ path: "expectedDate", message: "Enter the date it is expected." });
  if (!blank(source.orderDate) && (!isDate(source.orderDate) || source.orderDate > todayIn())) issues.push({ path: "orderDate", message: "Enter the date it was ordered, today or earlier." });
  // The signed-in buyer is taken from the transaction.
  if (!blank(source.ownerId)) issues.push({ path: "ownerId", message: "An order no longer has someone chosen from a list to look after it." });
  const { unitCostMinor, currency } = parsePrice(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, supplierId, supplier, orderReference: text(source.orderReference, 160), expectedDate: isDate(source.expectedDate) ? source.expectedDate : null, unitCostMinor, currency: unitCostMinor === null ? null : currency, orderDate: isDate(source.orderDate) && source.orderDate < todayIn() ? source.orderDate : null };
}

/** Records that an approved request has been ordered: from whom, under which reference, at what price, and when it is expected. */
export async function runPurchaseOrder(tx: Tx, actor: Actor, input: OrderInput, hosted=false) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  if (request.status !== "approved") throw conflict("NOT_APPROVED", request.status === "requested" ? "This request has not been approved yet." : "This request is not waiting to be ordered.");
  const supplier = input.supplierId ? await supplierName(tx, input.supplierId) : input.supplier!;
  await tx.execute(sql`
    update purchase_requests set status = 'ordered', supplier_id = ${input.supplierId}, supplier = ${supplier}, order_reference = ${input.orderReference}, expected_date = ${input.expectedDate},
      unit_cost_minor = ${input.unitCostMinor}, currency = ${input.currency}, ordered_at = coalesce(${input.orderDate ?? null}::date::timestamp at time zone ${timeZone()}, now()), owner_id = case when ${hosted} then ${actor.id}::uuid else owner_id end
    where id = ${request.id}`);
  await audit(tx, actor, "purchase.order", request.id, request.lab_id, { supplier, supplierId: input.supplierId, orderReference: input.orderReference });
  return one(tx, actor, request.id);
}

// ---- purchase.receive -------------------------------------------------------

const registration = z.object({
  kind: z.enum(["equipment", "tool"]), name: z.string(), brand: z.string().optional(), model: z.string().optional(),
  productTypeId: z.string().optional(), placeId: z.string().optional(), location: z.string().optional(),
  custom: z.record(z.string(), z.string()).optional(), purchaseDate: z.string().optional(), warranty: warrantySchema.optional(),
  rows: z.array(z.object({ tag: z.string().optional(), serial: z.string().optional(), assetNumber: z.string().optional() })).min(1).max(100),
});
export type ReceiveInput = {
  id: string; expectedVersion: number; quantity: number; note: string | null; invoiceNumber: string | null;
  registration?: z.infer<typeof registration>;
};
export function parsePurchaseReceive(payload: unknown): ReceiveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many arrived, 1 or more." });
  if (issues.length) throw validation(issues);
  const parsed = registration.optional().safeParse(source.registration);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  if (parsed.data && parsed.data.rows.length !== source.quantity) throw validation([{ path: "rows", message: "Provide one row for each unit delivered." }]);
  if (source.invoiceNumber != null && (typeof source.invoiceNumber !== "string" || source.invoiceNumber.length > 160)) {
    throw validation([{ path: "invoiceNumber", message: "Use up to 160 characters for the invoice number." }]);
  }
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, quantity: source.quantity as number,
    note: text(source.note), invoiceNumber: text(source.invoiceNumber, 160), registration: parsed.data };
}

/**
 * Records a delivery, in whole or in part. When the request names a supply, the delivery is added to that
 * supply's stock by an ordinary stock movement in the same transaction, so it is counted exactly once
 * however often the save is retried.
 */
export async function runPurchaseReceive(tx: Tx, actor: Actor, input: ReceiveInput) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  if (request.status !== "ordered" && request.status !== "partly_received") {
    throw conflict("NOT_ORDERED", request.status === "received" ? "Everything on this request has already been received." : "This request has not been ordered, so nothing can be received against it.");
  }
  const outstanding = request.approved_quantity! - request.received_quantity;
  if (input.quantity > outstanding) throw conflict("OVER_RECEIPT", `Only ${outstanding} more ${outstanding === 1 ? "is" : "are"} expected on this request.`, [{ path: "quantity", message: `Only ${outstanding} outstanding.` }]);
  if (request.item_id && input.registration) throw validation([{ path: "registration", message: "A supply delivery can only add stock." }]);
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
  // Only the locked request determines the destination. The receipt is immutable, so allocate tags first.
  let registered: { id: string; tag: string }[] = [];
  if (input.registration) {
    const { rows: identifiers, ...shared } = input.registration;
    const details = { ...shared, labId: request.lab_id, tracking: "individual" };
    const items = identifiers.length === 1
      ? [(await runItemCreate(tx, actor, parseItemCreate({ ...details, ...identifiers[0] }))).item]
      : (await runBatchCreate(tx, actor, parseBatchCreate({ ...details, rows: identifiers }))).items;
    registered = items.map(({ id, tag }) => ({ id, tag }));
  }
  const receipt = rows<{ id: string }>(await tx.execute(sql`
    insert into purchase_receipts (request_id, quantity, received_by, note, added_to_stock, invoice_number, registered)
    values (${request.id}, ${input.quantity}, ${actor.id}, ${input.note}, ${addedToStock}, ${input.invoiceNumber}, ${JSON.stringify(registered)}::jsonb)
    returning id`))[0]!;
  if (registered.length) {
    const warranty = input.registration?.warranty;
    await tx.execute(sql`update items set receipt_id = ${receipt.id} ${warranty ? sql`, ${warrantyColumns(warranty)}` : sql``}
      where id in ${uuids(registered.map(item => item.id))}`);
    await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      select ${actor.id}, 'item.received', 'item', id::text, lab_id, ${JSON.stringify({ requestId: request.id, receiptId: receipt.id, warranty })}::jsonb
      from items where id in ${uuids(registered.map(item => item.id))}`);
  }
  const received = request.received_quantity + input.quantity;
  await tx.execute(sql`update purchase_requests set received_quantity = ${received}, status = ${received === request.approved_quantity ? "received" : "partly_received"} where id = ${request.id}`);
  await audit(tx, actor, "purchase.receive", request.id, request.lab_id, { quantity: input.quantity, received, addedToStock, registered, invoiceNumber: input.invoiceNumber });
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
export async function runPurchaseCancel(tx: Tx, actor: Actor, input: CancelInput, hosted=false) {
  const request = await lockRequest(tx, input.id, input.expectedVersion);
  if(hosted && request.status!=="requested") throw conflict("ALREADY_DECIDED","Only a waiting request can be withdrawn.");
  if (request.status === "received" || request.status === "rejected" || request.status === "cancelled") throw conflict("ALREADY_CLOSED", "This request is already closed.");
  await tx.execute(sql`update purchase_requests set status = 'cancelled', close_note = ${input.note} where id = ${request.id}`);
  await audit(tx, actor, "purchase.cancel", request.id, request.lab_id, { note: input.note, received: request.received_quantity });
  return one(tx, actor, request.id);
}
