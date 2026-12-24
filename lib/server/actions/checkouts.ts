import { edition } from "@/lib/edition/server";
import { parseWorkOrderCreate, runWorkOrderCreate } from "./issues";
import { runService } from "./service";
import { partsGuard } from "../guards";
/** Handing equipment out, taking it back, the recipient's acceptance, and requests. */
import { requireDetached } from "./parts";
import { sql } from "drizzle-orm";
import { checkoutCapacity } from "@/lib/domain/condition";
import { tidyName } from "@/lib/domain/names";
import { isDate, todayIn } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { checkedOutUnits, listCheckouts, listRequests, type Checkout, type CheckoutRequest } from "../movements/checkouts";
import { readCurrentCondition } from "../assets/condition";
import { rows, type Tx } from "../db";
import { AppError, conflict, forbidden, notFound, validation, type Issue as FieldIssue } from "../errors";
import { isUuid, uuids } from "../query-helpers";
import { hasLoanHold, OPEN_END, readWindow, recordRequestStep, reservableUnits, reservedUnits } from "../movements/reservations";

const blank = (value: unknown) => value == null || value === "";
const text = (value: unknown, max = 500) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);
const stale = (what: string) => conflict("VERSION_CONFLICT", `Someone else changed this ${what}. Review the latest version before saving again.`);
const OUT_OF_DATE = "The page is out of date. Reload and try again.";

const audit = (tx: Tx, actor: Actor, action: string, entity: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, ${entity}, ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
const oneCheckout = async (tx: Tx, actor: Actor, id: string) => ({ checkout: (await listCheckouts(tx, actor, { ids: [id] }))[0] as Checkout });
const oneRequest = async (tx: Tx, actor: Actor, id: string) => ({ request: (await listRequests(tx, actor, { ids: [id] }))[0] as CheckoutRequest });

type Item = { id: string; lab_id: string; quantity: number; tracking: string; kind: string; tag: string; usable: boolean; in_transit: boolean };
async function lockItem(tx: Tx, itemId: string): Promise<Item> {
  const item = rows<Item>(
    await tx.execute(sql`
      select id, lab_id, quantity, tracking, kind, tag, (archived_at is null and lifecycle = 'active') as usable, transit_order_id is not null as in_transit
      from items where id = ${itemId} for update`),
  )[0];
  if (!item) throw notFound("That item no longer exists.");
  return item;
}

// ---- checkout.create --------------------------------------------------------

export type CheckoutInput = {
  itemId: string;
  quantity: number;
  recipientKind: "person" | "location" | "user";
  recipientUserId: string | null;
  requestVersion: number | null;
  recipientName: string;
  purpose: string | null;
  dueDate: string | null;
  requestId: string | null;
  conditionReason: string | null;
  included: string | null;
};

export function parseCheckoutCreate(payload: unknown): CheckoutInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const kind = source.recipientKind;
  const name = text(source.recipientName, 120);
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item to hand out." });
  const quantity = blank(source.quantity) ? 1 : source.quantity;
  if (!Number.isInteger(quantity) || (quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many units, 1 or more." });
  if (kind==="user" && isUuid(source.requestId)) {
    if(!isUuid(source.recipientUserId) || !Number.isInteger(source.requestVersion))
      issues.push({path:"requestId",message:"Review the current reservation and recipient."});
  } else if (kind !== "person" && kind !== "location") issues.push({ path: "recipientKind", message: "Choose who or where it is going." });
  else if (!name) issues.push({ path: "recipientName", message: kind === "person" ? "Enter the person's name." : "Enter the place." });
  if (!blank(source.dueDate) && !isDate(source.dueDate)) issues.push({ path: "dueDate", message: "Enter the date it is due back." });
  if (!blank(source.requestId) && !isUuid(source.requestId)) issues.push({ path: "requestId", message: "That request no longer exists." });
  const included=typeof source.included==="string"?source.included.trim():"";
  if(included.length>500 || (source.included!=null&&typeof source.included!=="string"))
    issues.push({path:"included",message:"Describe the included accessories in 500 characters or fewer."});
  const reason = typeof source.conditionReason === "string" ? source.conditionReason.trim() : "";
  if (reason.length > 500) issues.push({ path: "conditionReason", message: "Keep the reason to 500 characters or fewer." });
  if (issues.length) throw validation(issues);
  return {
    conditionReason: reason || null, included:included||null,
    itemId: source.itemId as string,
    quantity: quantity as number,
    recipientKind: kind as CheckoutInput["recipientKind"],
    recipientName: name ?? "",
    recipientUserId: kind==="user"?source.recipientUserId as string:null,
    requestVersion: kind==="user"?source.requestVersion as number:null,
    purpose: text(source.purpose),
    dueDate: isDate(source.dueDate) ? source.dueDate : null,
    requestId: isUuid(source.requestId) ? source.requestId : null,
  };
}

/**
 * Hands units of an item to a recipient. The item row is locked first, and what is free is worked out
 * from that locked state, so two people handing out the last unit at the same moment cannot both succeed.
 */
export async function runCheckoutCreate(tx: Tx, actor: Actor, input: CheckoutInput, hosted=false) {
  // Handing out equipment takes its parts with it, so nothing may be fitted or taken out while this is decided.
  await partsGuard(tx);
  const item = await lockItem(tx, input.itemId);
  if (item.kind === "supply") throw validation([{ path: "itemId", message: "Supplies are used up, not lent. Record a stock movement instead." }]);
  if (!item.usable) throw conflict("NOT_ACTIVE", `${item.tag} is archived or no longer in service and cannot be handed out.`);
  if (item.in_transit) throw conflict("IN_TRANSIT", `${item.tag} is on a transfer that has not been received yet.`);
  if (item.tracking === "individual" && input.quantity !== 1) throw validation([{ path: "quantity", message: "This is one individual asset." }]);
  await requireDetached(tx, item.id, "handed out");
  if (input.dueDate && input.dueDate < todayIn()) throw validation([{ path: "dueDate", message: "The due date cannot be in the past." }]);

  // A reservation can be consumed only by its active requester, within the agreed dates.
  let recipient=input.recipientName;
  if (input.recipientKind==="user" || (hosted && input.requestId)) {
    recipient = await edition.reservedRecipient(tx, actor, item, input);
  }
  const out = await checkedOutUnits(tx, item.id);
  // Units reserved for other requests on any day of this loan are not free to hand out; its own reservation is.
  const held = await reservedUnits(tx, item.id, { from: todayIn(), until: input.dueDate ?? OPEN_END }, input.requestId);
  if (held > 0 && input.quantity > item.quantity - out - held) {
    const left = Math.max(0, item.quantity - out - held);
    throw conflict("NOT_AVAILABLE", `${held} ${held === 1 ? "unit" : "units"} of ${item.tag} ${held === 1 ? "is" : "are"} reserved for other requests during this loan.`,
      [{ path: "quantity", message: left === 0 ? "None free for these dates." : `Only ${left} free for these dates.` }]);
  }
  const free = item.quantity - out;
  if (input.quantity > free) {
    throw conflict(
      "NOT_AVAILABLE",
      item.quantity === 1 ? `${item.tag} is already checked out. Record its return before handing it out again.` : `Only ${free} of ${item.quantity} units of ${item.tag} are free; ${out} are already checked out.`,
      [{ path: "quantity", message: free === 0 ? "None free." : `Only ${free} free.` }],
    );
  }

  // What is known about the units' condition decides how many can go and whether a reason is needed.
  const current = await readCurrentCondition(tx, item.id);
  const work = rows<{ n: number; down: boolean }>(
    await tx.execute(sql`
      select count(*)::int as n, bool_or(w.downtime_since is not null) as down from work_orders w join ref_options st on st.id = w.status_id
      where w.item_id = ${item.id} and (w.downtime_since is not null or st.seed_key in ('work_status.in_progress', 'work_status.under_testing', 'work_status.waiting_for_parts'))`),
  )[0]!;
  if (work.down || await hasLoanHold(tx,item.id)) throw conflict("NOT_USABLE", "This item is out of service. Record its return to service before lending it.");
  const activeWork = work.n;
  const capacity = checkoutCapacity({ quantity: item.quantity, checkedOut: out, individual: item.tracking === "individual", activeWork, current, requested: input.quantity });
  if (capacity.verdict === "refused") {
    const already = out > 0 ? ` ${out} of ${item.quantity} ${out === 1 ? "is" : "are"} already checked out.` : "";
    throw conflict("NOT_USABLE", `${item.tag}: ${capacity.why}${already}`, [{ path: "quantity", message: capacity.usableFree === 0 ? "None can be taken." : `Only ${capacity.usableFree} can be taken.` }]);
  }
  if (held && input.quantity+held>capacity.usableFree)
    throw conflict("NOT_AVAILABLE","Other reservations need the remaining usable units.");
  if (capacity.verdict === "reason_needed" && !input.conditionReason) {
    throw validation([{ path: "conditionReason", message: "Say why it is being handed out in this condition." }]);
  }

  if (input.requestId) {
    const request = rows<{ item_id: string; quantity: number; fulfilled_quantity: number; status: string }>(
      await tx.execute(sql`select item_id, quantity, fulfilled_quantity, status from checkout_requests where id = ${input.requestId} for update`),
    )[0];
    if (!request || request.item_id !== item.id) throw validation([{ path: "requestId", message: "That request is not for this item." }]);
    if (!OPEN.includes(request.status)) throw conflict("REQUEST_CLOSED", "That request has already been fulfilled or cancelled.");
    const wanted = request.quantity - request.fulfilled_quantity;
    if (input.quantity > wanted) throw validation([{ path: "quantity", message: `The request has ${wanted} still to hand out.` }]);
    const fulfilled = request.fulfilled_quantity + input.quantity;
    const next = fulfilled === request.quantity ? "fulfilled" : "partly_fulfilled";
    await tx.execute(sql`update checkout_requests set fulfilled_quantity = ${fulfilled}, status = ${next} where id = ${input.requestId}`);
    await recordRequestStep(tx, actor, input.requestId, request.status, next, `${input.quantity} handed out`);
  }
  const acceptance = input.recipientKind==="user"?"pending":"not_required";
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into checkouts (item_id, quantity, recipient_kind, recipient_user_id, recipient_name, purpose, due_date, checked_out_by, request_id, acceptance, condition_reason, included)
      values (${item.id}, ${input.quantity}, ${input.recipientKind}, ${input.recipientUserId}, ${recipient}, ${input.purpose}, ${input.dueDate}, ${actor.id}, ${input.requestId}, ${acceptance}, ${input.conditionReason}, ${input.included})
      returning id`),
  )[0]!;
  await audit(tx, actor, "checkout.create", "checkout", created.id, item.lab_id, { itemId: item.id, quantity: input.quantity, recipient, kind: input.recipientKind, recipientUserId:input.recipientUserId });
  return oneCheckout(tx, actor, created.id);
}

// ---- returning --------------------------------------------------------------

type Locked = { id: string; item_id: string; lab_id: string; quantity: number; returned_quantity: number; status: string; acceptance: string; version: number };
async function lockCheckout(tx: Tx, id: string, expectedVersion: number): Promise<Locked> {
  // The item is locked before the checkout, the same order a new checkout takes them in.
  const item = rows<{ item_id: string }>(await tx.execute(sql`select item_id from checkouts where id = ${id}`))[0];
  if (!item) throw notFound("That checkout no longer exists.");
  await tx.execute(sql`select id from items where id = ${item.item_id} for update`);
  const found = rows<Locked>(
    await tx.execute(sql`
      select c.id, c.item_id, i.lab_id, c.quantity, c.returned_quantity, c.status, c.acceptance, c.version
      from checkouts c join items i on i.id = c.item_id where c.id = ${id} for update of c`),
  )[0]!;
  if (found.version !== expectedVersion) throw stale("checkout");
  return found;
}

/** The one place a checkout's outstanding units are closed off: an ordinary return, a recovery, or a loss. */
async function takeBack(tx: Tx, actor: Actor, checkout: Locked, quantity: number, note: string | null, reason: "return" | "recovery" | "lost") {
  const outstanding = checkout.quantity - checkout.returned_quantity;
  if (checkout.status !== "active") throw conflict("ALREADY_RETURNED", "Everything on this checkout has already been returned.");
  if (quantity > outstanding) throw conflict("OVER_RETURN", `Only ${outstanding} ${outstanding === 1 ? "unit is" : "units are"} still out.`, [{ path: "quantity", message: `Only ${outstanding} still out.` }]);
  const all = quantity === outstanding;
  await tx.execute(sql`insert into checkout_returns (checkout_id, quantity, received_by, note, reason) values (${checkout.id}, ${quantity}, ${actor.id}, ${note}, ${reason})`);
  // Once everything is back there is nothing left to confirm, so a waiting acceptance is cancelled.
  const acceptance = all && checkout.acceptance === "pending" ? "cancelled" : checkout.acceptance;
  await tx.execute(sql`
    update checkouts set returned_quantity = returned_quantity + ${quantity}, status = ${all ? "returned" : "active"},
      closed_at = ${all ? sql`now()` : sql`null`}, acceptance = ${acceptance}
    where id = ${checkout.id}`);
  return all;
}

export type ReturnInput = { id: string; expectedVersion: number; quantity: number | null; note: string | null; damaged:boolean };
export function parseCheckoutReturn(payload: unknown): ReturnInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That checkout no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if(source.damaged===true && !text(source.note)) issues.push({path:"note",message:"Describe the damage."});
  if (!blank(source.quantity) && (!Number.isInteger(source.quantity) || (source.quantity as number) < 1)) issues.push({ path: "quantity", message: "Enter how many came back, 1 or more." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, quantity: blank(source.quantity) ? null : (source.quantity as number), note: text(source.note), damaged:source.damaged===true };
}

/** Records that units came back. Allowed whatever has happened to the item since: a retired or archived item can still be returned. */
export async function runCheckoutReturn(tx: Tx, actor: Actor, input: ReturnInput) {
  const checkout = await lockCheckout(tx, input.id, input.expectedVersion);
  const quantity = input.quantity ?? checkout.quantity - checkout.returned_quantity;
  const all = await takeBack(tx, actor, checkout, quantity, input.note, "return");
  let repairId:string|null=null;
  if(input.damaged){
    const priority=rows<{id:string}>(await tx.execute(sql`select id from ref_options where field='priority'
      and archived_at is null order by (seed_key='priority.high') desc,sort_order,id limit 1`))[0];
    if(!priority) throw conflict("NOT_AVAILABLE","Set up a repair priority first.");
    const {workOrder}=await runWorkOrderCreate(tx,actor,parseWorkOrderCreate({itemId:checkout.item_id,
      priorityId:priority.id,title:"Damage on return · "+quantity+" unit(s)",description:input.note,requiresTest:true}));
    repairId=workOrder.id;
    // A group with units still out cannot enter whole-asset downtime yet. The damage hold
    // in reservableUnits and checkout.create protects it while staff account for the rest.
    if(!await checkedOutUnits(tx,checkout.item_id) && !(await tx.execute(sql`select 1 from work_orders
      where item_id=${checkout.item_id} and downtime_since is not null`)).rowCount)
      await runService(tx,actor,{id:workOrder.id,expectedVersion:workOrder.version,kind:"start",note:input.note!},true);
  }
  await audit(tx, actor, "checkout.return", "checkout", checkout.id, checkout.lab_id, { quantity, all, repairId });
  return oneCheckout(tx, actor, checkout.id);
}

// ---- checkout.due: another return date --------------------------------------

export type DueInput = { id: string; expectedVersion: number; dueDate: string | null; note: string | null };
export function parseCheckoutDue(payload: unknown): DueInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That checkout no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (!blank(source.dueDate) && !isDate(source.dueDate)) issues.push({ path: "dueDate", message: "Enter the whole date, or leave it empty for none." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, dueDate: isDate(source.dueDate) ? source.dueDate : null, note: text(source.note) };
}

/**
 * Agrees another return date while the units stay out. The loan keeps its reference, its borrower and the day it began,
 * and what the date was before is kept with it (the audit event is what the list reads).
 */
export async function runCheckoutDue(tx: Tx, actor: Actor, input: DueInput) {
  const checkout = await lockCheckout(tx, input.id, input.expectedVersion);
  if (checkout.status !== "active") throw conflict("ALREADY_RETURNED", "Everything on this checkout has already been returned.");
  const before = rows<{ due: string | null }>(await tx.execute(sql`select to_char(due_date, 'YYYY-MM-DD') as due from checkouts where id = ${checkout.id}`))[0]!.due;
  if (input.dueDate === before) throw validation([{ path: "dueDate", message: before ? "That is the return date it already has." : "It has no return date yet. Enter one." }]);
  if (input.dueDate && input.dueDate < todayIn()) throw validation([{ path: "dueDate", message: "The return date cannot be in the past." }]);
  // Keeping it longer must not take units that are set aside for others on those days. A shorter loan never can.
  if (before && (!input.dueDate || input.dueDate > before)) {
    const held = await reservedUnits(tx, checkout.item_id, { from: before < todayIn() ? todayIn() : before, until: input.dueDate ?? OPEN_END });
    const { quantity } = rows<{ quantity: number }>(await tx.execute(sql`select quantity from items where id = ${checkout.item_id}`))[0]!;
    if (held > 0 && held > quantity - (await checkedOutUnits(tx, checkout.item_id)))
      throw conflict("NOT_AVAILABLE", "It is set aside for another request before then. Choose an earlier date, or change that request.", [{ path: "dueDate", message: "Set aside for another request." }]);
  }
  await tx.execute(sql`update checkouts set due_date = ${input.dueDate} where id = ${checkout.id}`);
  await audit(tx, actor, "checkout.due", "checkout", checkout.id, checkout.lab_id, { from: before, to: input.dueDate, note: input.note });
  return oneCheckout(tx, actor, checkout.id);
}

// ---- checkout.createMany and checkout.returnMany: several at once ------------

/** A tick list on one screen: more than this is not something a person has looked at. */
const MOST = 100;

export type CreateManyInput = { itemIds: string[]; shared: Omit<CheckoutInput, "itemId"> };
export function parseCheckoutCreateMany(payload: unknown): CreateManyInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const ids = Array.isArray(source.itemIds) ? source.itemIds : [];
  if (ids.length < 1 || ids.length > MOST || !ids.every(isUuid) || new Set(ids).size !== ids.length) throw validation([{ path: "itemIds", message: `Choose between 1 and ${MOST} different assets.` }]);
  const { itemId: _itemId, ...shared } = parseCheckoutCreate({
    itemId: ids[0], quantity: 1, recipientKind: source.recipientKind === "user" ? null : source.recipientKind, recipientName: source.recipientName, purpose: source.purpose, dueDate: source.dueDate,
  });
  return { itemIds: ids as string[], shared };
}

/** A refusal names the asset that stopped the others. On its own page there is only one it can mean; in a list there is not. */
function naming(error: unknown, tag: string): unknown {
  if (!(error instanceof AppError)) return error;
  if (error.issues.some((issue) => issue.path === "conditionReason")) return conflict("NOT_USABLE", `${tag} works only partly. Hand it out on its own page, where you can say why it goes out.`);
  if (error.code === "VALIDATION" || error.message.startsWith(tag)) return error;
  return new AppError(error.status, error.code, `${tag}: ${error.message}`, error.issues);
}

/** One loan for each asset, all to the same person or place. Each is held to the rules of a single hand-out; if one is refused, none goes out. */
export async function runCheckoutCreateMany(tx: Tx, actor: Actor, input: CreateManyInput) {
  const items = rows<{ id: string; tag: string; tracking: string }>(await tx.execute(sql`select id, tag, tracking from items where id in ${uuids(input.itemIds)} order by tag`));
  const group = items.find((item) => item.tracking === "group");
  if (group) throw validation([{ path: "itemIds", message: `${group.tag} is a group: hand it out on its own page, where you can say how many go.` }]);
  const supply = items.find((item) => item.tracking === "stock");
  if (supply) throw validation([{ path: "itemIds", message: `${supply.tag} is a supply, which is used up, not lent.` }]);
  const checkouts: Checkout[] = [];
  // Always in the same order, so two people lending overlapping lists wait for each other instead of blocking each other.
  for (const itemId of [...input.itemIds].sort()) {
    try {
      checkouts.push((await runCheckoutCreate(tx, actor, { ...input.shared, itemId })).checkout);
    } catch (error) {
      throw naming(error, items.find((item) => item.id === itemId)?.tag ?? "One of these assets");
    }
  }
  return { checkouts };
}

export type ReturnManyInput = { loans: { id: string; expectedVersion: number }[]; note: string | null };
export function parseCheckoutReturnMany(payload: unknown): ReturnManyInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const loans = (Array.isArray(source.loans) ? source.loans : []).map((entry) => (entry ?? {}) as { id: string; expectedVersion: number });
  if (loans.length < 1 || loans.length > MOST || new Set(loans.map((loan) => loan.id)).size !== loans.length) throw validation([{ path: "loans", message: `Choose between 1 and ${MOST} different loans.` }]);
  if (!loans.every((loan) => isUuid(loan.id) && Number.isInteger(loan.expectedVersion))) throw validation([{ path: "loans", message: OUT_OF_DATE }]);
  return { loans: loans.map(({ id, expectedVersion }) => ({ id, expectedVersion })), note: text(source.note) };
}

/** Everything still out on each loan is back. If one of them changed since it was shown, or is already back, nothing is recorded. */
export async function runCheckoutReturnMany(tx: Tx, actor: Actor, input: ReturnManyInput) {
  const found = rows<{ id: string; ref: string; status: string }>(await tx.execute(sql`
    select id, 'CO-' || lpad(number::text, greatest(5, length(number::text)), '0') as ref, status from checkouts where id in ${uuids(input.loans.map((loan) => loan.id))} order by item_id, id`));
  if (found.length !== input.loans.length) throw notFound("One of these loans no longer exists.");
  const back = found.find((loan) => loan.status !== "active");
  if (back) throw conflict("ALREADY_RETURNED", `${back.ref} has already been returned. Nothing was recorded.`);
  let units = 0;
  // In the order of their items, as hand-outs take them.
  for (const { id } of found) {
    const { checkout } = await runCheckoutReturn(tx, actor, { id, expectedVersion: input.loans.find((loan) => loan.id === id)!.expectedVersion, quantity: null, note: input.note, damaged: false });
    units += checkout.returns.at(-1)!.quantity;
  }
  return { loans: found.length, units };
}

// ---- checkout.respond: the recipient confirms or declines -------------------

export type RespondInput = { id: string; expectedVersion: number; decision: "accepted" | "declined"; note: string | null };
export function parseCheckoutRespond(payload: unknown): RespondInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const note = text(source.note);
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That checkout no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (source.decision !== "accepted" && source.decision !== "declined") issues.push({ path: "decision", message: "Choose to confirm or to decline." });
  if (source.decision === "declined" && !note) issues.push({ path: "note", message: "Say why you are declining." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, decision: source.decision as RespondInput["decision"], note };
}

/**
 * Records an acknowledgement or dispute after the hosted recipient check. A response belongs to one
 * checkout and is accepted only while that checkout is active and waiting: an old link or a repeated
 * click cannot touch a later checkout or apply twice. Declining disputes the handover; it does not
 * return anything.
 */
export async function runCheckoutRespond(tx: Tx, actor: Actor, input: RespondInput) {
  const checkout = await lockCheckout(tx, input.id, input.expectedVersion);
  if (checkout.status !== "active" || checkout.acceptance !== "pending") throw conflict("NOT_PENDING", "This handover is no longer waiting to be confirmed.");
  // Declining is a statement by the recipient ("I do not have it" or "this is wrong"). It is not evidence that the
  // units are back in the lab, so nothing is returned: they stay out, and not lendable, until a real
  // return is recorded or a loss is accounted for.
  await tx.execute(sql`update checkouts set acceptance = ${input.decision}, acceptance_at = clock_timestamp(), acceptance_note = ${input.note} where id = ${checkout.id}`);
  await audit(tx, actor, "checkout.respond", "checkout", checkout.id, checkout.lab_id, { decision: input.decision, note:input.note });
  return oneCheckout(tx, actor, checkout.id);
}

// ---- checkout.recover: closing a checkout nobody can return -

export type RecoverInput = { id: string; expectedVersion: number; disposition: "found" | "lost"; note: string };
export function parseCheckoutRecover(payload: unknown): RecoverInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const note = text(source.note);
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That checkout no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (source.disposition !== "found" && source.disposition !== "lost") issues.push({ path: "disposition", message: "Say whether the units are back at the site or are lost." });
  if (!note) issues.push({ path: "note", message: source.disposition === "lost" ? "Say what is known about the loss." : "Say where the units were found and who checked." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, disposition: source.disposition as RecoverInput["disposition"], note: note! };
}

/**
 * Closes a checkout that cannot be returned by its recipient. It must say which of two
 * things is true, and each has its consequence in the same transaction:
 *  - found: the units are physically back in the lab. They become available again.
 *  - lost: the units are gone. They are taken off the record at once (a single asset is marked lost; a
 *    group's count is reduced), so they can never be handed out again.
 * A note alone never puts units back into the lendable pool.
 */
export async function runCheckoutRecover(tx: Tx, actor: Actor, input: RecoverInput) {
  const checkout = await lockCheckout(tx, input.id, input.expectedVersion); // also locks the item
  const quantity = checkout.quantity - checkout.returned_quantity;
  await takeBack(tx, actor, checkout, quantity, input.note, input.disposition === "found" ? "recovery" : "lost");
  if (input.disposition === "lost") {
    const item = rows<{ quantity: number; tracking: string }>(await tx.execute(sql`select quantity, tracking from items where id = ${checkout.item_id}`))[0]!;
    if (item.tracking === "group" && quantity < item.quantity) {
      await tx.execute(sql`update items set quantity = quantity - ${quantity} where id = ${checkout.item_id}`);
    } else {
      // The single asset, or every unit of the group, is gone: the record is marked lost and leaves the lists.
      await tx.execute(sql`update items set lifecycle = 'lost' where id = ${checkout.item_id}`);
    }
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, 'item.lost', 'item', ${checkout.item_id}, ${checkout.lab_id}, ${JSON.stringify({ checkoutId: checkout.id, quantity, note: input.note })}::jsonb)`);
  }
  await audit(tx, actor, "checkout.recover", "checkout", checkout.id, checkout.lab_id, { quantity, disposition: input.disposition, note: input.note });
  return oneCheckout(tx, actor, checkout.id);
}
// ---- requests ---------------------------------------------------------------

/** States in which a request is still open: it can be reserved, handed out, withdrawn or declined. */
const OPEN = ["pending", "reserved", "partly_fulfilled"];

export type RequestInput = { itemId: string; quantity: number; purpose: string | null; neededBy: string | null; wanted: { from: string; until: string } | null };
export function parseRequestCreate(payload: unknown): RequestInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const quantity = blank(source.quantity) ? 1 : source.quantity;
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item you need." });
  if (!Number.isInteger(quantity) || (quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many you need, 1 or more." });
  if (!blank(source.neededBy) && !isDate(source.neededBy)) issues.push({ path: "neededBy", message: "Enter the date you need it by." });
  if (issues.length) throw validation(issues);
  // The dates wanted are optional, as before; when given, both ends are needed.
  const wanted = blank(source.wantedFrom) && blank(source.wantedUntil) ? null : readWindow(source.wantedFrom, source.wantedUntil);
  return { itemId: source.itemId as string, quantity: quantity as number, purpose: text(source.purpose), neededBy: isDate(source.neededBy) ? source.neededBy : wanted?.from ?? null, wanted };
}

/** Asks for an item. Nothing is set aside: units are only taken out of the free pool when they are actually handed over. */
export async function runRequestCreate(tx: Tx, actor: Actor, input: RequestInput) {
  // The item is locked, so its lab, its state and its count cannot change between this check and the insert.
  const item = await lockItem(tx, input.itemId);
  if (item.kind === "supply" || !item.usable) throw validation([{ path: "itemId", message: "This item cannot be requested." }]);
  if (input.quantity > item.quantity) throw validation([{ path: "quantity", message: `There are only ${item.quantity} of these.` }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into checkout_requests (item_id, quantity, requester_id, purpose, needed_by, wanted_from, wanted_until)
      values (${item.id}, ${input.quantity}, ${actor.id}, ${input.purpose}, ${input.neededBy}, ${input.wanted?.from ?? null}, ${input.wanted?.until ?? null}) returning id`),
  )[0]!;
  await recordRequestStep(tx, actor, created.id, null, "pending", input.purpose, input.wanted);
  await audit(tx, actor, "request.create", "request", created.id, item.lab_id, { itemId: item.id, quantity: input.quantity });
  return oneRequest(tx, actor, created.id);
}

export type RequestCancelInput = { id: string; expectedVersion: number; note: string | null };
export function parseRequestCancel(payload: unknown): RequestCancelInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That request no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, note: text(source.note) };
}

/** One's own request is withdrawn; anyone else's is declined with a reason. What was already handed out stays handed out. */
export async function runRequestCancel(tx: Tx, actor: Actor, input: RequestCancelInput) {
  // Item first, then the request: the same order as handing out for a request. Rights are checked against the
  // lab the locked item is in now, not one read before a move.
  const pointer = rows<{ item_id: string }>(await tx.execute(sql`select item_id from checkout_requests where id = ${input.id}`))[0];
  if (!pointer) throw notFound("That request no longer exists.");
  const item = await lockItem(tx, pointer.item_id);
  const found = rows<{ id: string; requester_id: string; status: string; version: number }>(
    await tx.execute(sql`select id, requester_id, status, version from checkout_requests where id = ${input.id} for update`),
  )[0];
  if (!found) throw notFound("That request no longer exists.");
  const request = { ...found, lab_id: item.lab_id };
  if (request.requester_id !== actor.id) {
    if (!input.note) throw validation([{ path: "note", message: "Say why the request is being declined." }]);
  }
  if (request.version !== input.expectedVersion) throw stale("request");
  if (!OPEN.includes(request.status)) throw conflict("REQUEST_CLOSED", "That request has already been fulfilled or cancelled.");
  // Closing it releases whatever it still held; units already handed out stay handed out.
  await tx.execute(sql`update checkout_requests set status = 'cancelled', closed_by = ${actor.id}, close_note = ${input.note} where id = ${request.id}`);
  await recordRequestStep(tx, actor, request.id, request.status, "cancelled", input.note);
  await audit(tx, actor, "request.cancel", "request", request.id, request.lab_id, { note: input.note });
  return oneRequest(tx, actor, request.id);
}

/** Staff decline someone's request with a reason. It releases what the request held, as a withdrawal does. */
export function parseRequestDecline(payload: unknown): RequestCancelInput {
  const input = parseRequestCancel(payload);
  if (!input.note) throw validation([{ path: "note", message: "Say why the request is being declined." }]);
  return input;
}
export const runRequestDecline = runRequestCancel;

export type ReserveInput = { id: string; expectedVersion: number; window: { from: string; until: string } };
export function parseRequestReserve(payload: unknown): ReserveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That request no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, window: readWindow(source.from, source.until) };
}

/**
 * Sets units aside for an approved window. The item is locked first, so two people promising the last unit for
 * overlapping days are decided one after the other, and the second is told what is left.
 */
export async function runRequestReserve(tx: Tx, actor: Actor, input: ReserveInput) {
  const pointer = rows<{ item_id: string }>(await tx.execute(sql`select item_id from checkout_requests where id = ${input.id}`))[0];
  if (!pointer) throw notFound("That request no longer exists.");
  const item = await lockItem(tx, pointer.item_id);
  const request = rows<{ status: string; version: number; quantity: number; fulfilled_quantity: number }>(
    await tx.execute(sql`select status, version, quantity, fulfilled_quantity from checkout_requests where id = ${input.id} for update`),
  )[0]!;
  if (request.version !== input.expectedVersion) throw stale("request");
  if (request.status !== "pending" && request.status !== "reserved") throw conflict("REQUEST_CLOSED", "That request has already been handed out, withdrawn or declined.");
  if (!item.usable) throw conflict("NOT_ACTIVE", `${item.tag} is archived or no longer in service and cannot be reserved.`);
  const wanted = request.quantity - request.fulfilled_quantity;
  const left = await reservableUnits(tx, item, input.window, input.id);
  if (wanted > left) {
    throw conflict("NOT_AVAILABLE", left === 0 ? `No units of ${item.tag} are free on those dates.` : `Only ${left} of ${item.tag} ${left === 1 ? "is" : "are"} free on those dates; the request needs ${wanted}.`,
      [{ path: "from", message: left === 0 ? "None free on these dates." : `Only ${left} free on these dates.` }]);
  }
  await tx.execute(sql`update checkout_requests set status = 'reserved', reserved_from = ${input.window.from}, reserved_until = ${input.window.until} where id = ${input.id}`);
  await recordRequestStep(tx, actor, input.id, request.status, "reserved", null, input.window);
  await audit(tx, actor, "request.reserve", "request", input.id, item.lab_id, { from: input.window.from, until: input.window.until, quantity: wanted });
  return oneRequest(tx, actor, input.id);
}
