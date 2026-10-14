import { partsGuard } from "../guards";
/** Handing equipment out, taking it back, the recipient's acceptance, and requests. */
import { notify } from "../attention";
import { requireDetached } from "./parts";
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { isDate, todayIn } from "@/lib/domain/weeks";
import { requireAdministrator, requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { checkedOutUnits, listCheckouts, listRequests, type Checkout, type CheckoutRequest } from "../checkouts";
import { rows, type Tx } from "../db";
import { conflict, forbidden, notFound, validation, type Issue as FieldIssue } from "../errors";
import { requireLabRead } from "../inventory";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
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
  recipientKind: "user" | "person" | "location";
  recipientUserId: string | null;
  recipientName: string | null;
  purpose: string | null;
  dueDate: string | null;
  requireAcceptance: boolean;
  requestId: string | null;
};

export function parseCheckoutCreate(payload: unknown): CheckoutInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const kind = source.recipientKind;
  const name = text(source.recipientName, 120);
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item to hand out." });
  const quantity = blank(source.quantity) ? 1 : source.quantity;
  if (!Number.isInteger(quantity) || (quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many units, 1 or more." });
  if (kind !== "user" && kind !== "person" && kind !== "location") issues.push({ path: "recipientKind", message: "Choose who or where it is going." });
  if (kind === "user" && !isUuid(source.recipientUserId)) issues.push({ path: "recipientUserId", message: "Choose the person from the list." });
  if ((kind === "person" || kind === "location") && !name) issues.push({ path: "recipientName", message: kind === "person" ? "Enter the person's name." : "Enter the place." });
  if (!blank(source.dueDate) && !isDate(source.dueDate)) issues.push({ path: "dueDate", message: "Enter the date it is due back." });
  if (!blank(source.requestId) && !isUuid(source.requestId)) issues.push({ path: "requestId", message: "That request no longer exists." });
  if (source.requireAcceptance === true && kind !== "user") issues.push({ path: "requireAcceptance", message: "Only a person with an account can confirm receipt." });
  if (issues.length) throw validation(issues);
  return {
    itemId: source.itemId as string,
    quantity: quantity as number,
    recipientKind: kind as CheckoutInput["recipientKind"],
    recipientUserId: kind === "user" ? (source.recipientUserId as string) : null,
    recipientName: kind === "user" ? null : name,
    purpose: text(source.purpose),
    dueDate: isDate(source.dueDate) ? source.dueDate : null,
    requireAcceptance: source.requireAcceptance === true,
    requestId: isUuid(source.requestId) ? source.requestId : null,
  };
}

/**
 * Hands units of an item to a recipient. The item row is locked first, and what is free is worked out
 * from that locked state, so two people handing out the last unit at the same moment cannot both succeed.
 */
export async function runCheckoutCreate(tx: Tx, actor: Actor, input: CheckoutInput) {
  // Handing out equipment takes its parts with it, so nothing may be fitted or taken out while this is decided.
  await partsGuard(tx);
  const item = await lockItem(tx, input.itemId);
  await requireLabWrite(tx, actor, item.lab_id);
  if (item.kind === "supply") throw validation([{ path: "itemId", message: "Supplies are used up, not lent. Record a stock movement instead." }]);
  if (!item.usable) throw conflict("NOT_ACTIVE", `${item.tag} is archived or no longer in service and cannot be handed out.`);
  if (item.in_transit) throw conflict("IN_TRANSIT", `${item.tag} is on a transfer that has not been received yet.`);
  if (item.tracking === "individual" && input.quantity !== 1) throw validation([{ path: "quantity", message: "This is one individual asset." }]);
  await requireDetached(tx, item.id, "handed out");
  if (input.dueDate && input.dueDate < todayIn()) throw validation([{ path: "dueDate", message: "The due date cannot be in the past." }]);

  const out = await checkedOutUnits(tx, item.id);
  const free = item.quantity - out;
  if (input.quantity > free) {
    throw conflict(
      "NOT_AVAILABLE",
      item.quantity === 1 ? `${item.tag} is already checked out. Record its return before handing it out again.` : `Only ${free} of ${item.quantity} units of ${item.tag} are free; ${out} are already checked out.`,
      [{ path: "quantity", message: free === 0 ? "None free." : `Only ${free} free.` }],
    );
  }

  let recipientName = input.recipientName;
  if (input.recipientUserId) {
    const user = rows<{ name: string; active: boolean }>(await tx.execute(sql`select name, active from users where id = ${input.recipientUserId}`))[0];
    if (!user?.active) throw validation([{ path: "recipientUserId", message: "Choose a person who can sign in." }]);
    recipientName = user.name;
  }
  if (input.requestId) {
    const request = rows<{ item_id: string; quantity: number; fulfilled_quantity: number; status: string }>(
      await tx.execute(sql`select item_id, quantity, fulfilled_quantity, status from checkout_requests where id = ${input.requestId} for update`),
    )[0];
    if (!request || request.item_id !== item.id) throw validation([{ path: "requestId", message: "That request is not for this item." }]);
    if (request.status !== "pending" && request.status !== "partly_fulfilled") throw conflict("REQUEST_CLOSED", "That request has already been fulfilled or cancelled.");
    const wanted = request.quantity - request.fulfilled_quantity;
    if (input.quantity > wanted) throw validation([{ path: "quantity", message: `The request has ${wanted} still to hand out.` }]);
    const fulfilled = request.fulfilled_quantity + input.quantity;
    await tx.execute(sql`update checkout_requests set fulfilled_quantity = ${fulfilled}, status = ${fulfilled === request.quantity ? "fulfilled" : "partly_fulfilled"} where id = ${input.requestId}`);
  }
  // Someone taking an item themselves has, by doing so, received it: there is nothing further to confirm.
  const acceptance = input.requireAcceptance && input.recipientUserId !== actor.id && !actor.localWorkspace ? "pending" : "not_required";
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into checkouts (item_id, quantity, recipient_kind, recipient_user_id, recipient_name, purpose, due_date, checked_out_by, request_id, acceptance)
      values (${item.id}, ${input.quantity}, ${input.recipientKind}, ${input.recipientUserId}, ${recipientName}, ${input.purpose}, ${input.dueDate}, ${actor.id}, ${input.requestId}, ${acceptance})
      returning id`),
  )[0]!;
  await notify(tx, actor, input.recipientUserId, "checkout", acceptance === "pending" ? `${item.tag} was handed to you. Please confirm that you have it.` : `${item.tag} was handed to you.`, "/checkouts", `checkout:${created.id}`);
  await audit(tx, actor, "checkout.create", "checkout", created.id, item.lab_id, { itemId: item.id, quantity: input.quantity, recipient: recipientName, kind: input.recipientKind });
  return oneCheckout(tx, actor, created.id);
}

// ---- returning --------------------------------------------------------------

type Locked = { id: string; item_id: string; lab_id: string; quantity: number; returned_quantity: number; status: string; acceptance: string; recipient_user_id: string | null; version: number };
async function lockCheckout(tx: Tx, id: string, expectedVersion: number): Promise<Locked> {
  // The item is locked before the checkout, the same order a new checkout takes them in.
  const item = rows<{ item_id: string }>(await tx.execute(sql`select item_id from checkouts where id = ${id}`))[0];
  if (!item) throw notFound("That checkout no longer exists.");
  await tx.execute(sql`select id from items where id = ${item.item_id} for update`);
  const found = rows<Locked>(
    await tx.execute(sql`
      select c.id, c.item_id, i.lab_id, c.quantity, c.returned_quantity, c.status, c.acceptance, c.recipient_user_id, c.version
      from checkouts c join items i on i.id = c.item_id where c.id = ${id} for update of c`),
  )[0]!;
  if (found.version !== expectedVersion) throw stale("checkout");
  return found;
}

/** The one place a checkout's outstanding units are closed off: an ordinary return, a recovery by an administrator, or a loss. */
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

export type ReturnInput = { id: string; expectedVersion: number; quantity: number | null; note: string | null };
export function parseCheckoutReturn(payload: unknown): ReturnInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That checkout no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: OUT_OF_DATE });
  if (!blank(source.quantity) && (!Number.isInteger(source.quantity) || (source.quantity as number) < 1)) issues.push({ path: "quantity", message: "Enter how many came back, 1 or more." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, quantity: blank(source.quantity) ? null : (source.quantity as number), note: text(source.note) };
}

/** Records that units came back. Allowed whatever has happened to the item since: a retired or archived item can still be returned. */
export async function runCheckoutReturn(tx: Tx, actor: Actor, input: ReturnInput) {
  const checkout = await lockCheckout(tx, input.id, input.expectedVersion);
  await requireLabWrite(tx, actor, checkout.lab_id);
  const quantity = input.quantity ?? checkout.quantity - checkout.returned_quantity;
  const all = await takeBack(tx, actor, checkout, quantity, input.note, "return");
  await audit(tx, actor, "checkout.return", "checkout", checkout.id, checkout.lab_id, { quantity, all });
  return oneCheckout(tx, actor, checkout.id);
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
 * The person the item was handed to confirms they have it, or declines. A response belongs to one
 * checkout and is accepted only while that checkout is active and waiting: an old link or a repeated
 * click cannot touch a later checkout or apply twice. Declining disputes the handover; it does not
 * return anything.
 */
export async function runCheckoutRespond(tx: Tx, actor: Actor, input: RespondInput) {
  const checkout = await lockCheckout(tx, input.id, input.expectedVersion);
  if (checkout.recipient_user_id !== actor.id) throw forbidden("Only the person it was handed to can confirm or decline.");
  if (checkout.status !== "active" || checkout.acceptance !== "pending") throw conflict("NOT_PENDING", "This handover is no longer waiting for your answer.");
  // Declining is a statement by the recipient ("I do not have it" or "this is wrong"). It is not evidence that the
  // units are back in the lab, so nothing is returned: they stay out, and not lendable, until the lab's staff
  // record a real return or account for a loss.
  await tx.execute(sql`update checkouts set acceptance = ${input.decision}, acceptance_at = clock_timestamp(), acceptance_note = ${input.note} where id = ${checkout.id}`);
  const giver = rows<{ checked_out_by: string; tag: string }>(await tx.execute(sql`select c.checked_out_by, i.tag from checkouts c join items i on i.id = c.item_id where c.id = ${checkout.id}`))[0]!;
  await notify(tx, actor, giver.checked_out_by, "checkout", input.decision === "accepted" ? `${actor.name} confirmed receiving ${giver.tag}.` : `${actor.name} says they do not have ${giver.tag}, or that it is wrong. It is still recorded as out: find it and record its return, or account for it as lost. They wrote: ${input.note}`, "/checkouts", `checkout-response:${checkout.id}`);
  await audit(tx, actor, "checkout.respond", "checkout", checkout.id, checkout.lab_id, { decision: input.decision });
  return oneCheckout(tx, actor, checkout.id);
}

// ---- checkout.recover: an administrator closes a checkout nobody can return -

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
 * An administrator closes a checkout that cannot be returned by its recipient. It must say which of two
 * things is true, and each has its consequence in the same transaction:
 *  - found: the units are physically back in the lab. They become available again.
 *  - lost: the units are gone. They are taken off the record at once (a single asset is marked lost; a
 *    group's count is reduced), so they can never be handed out again.
 * A note alone never puts units back into the lendable pool.
 */
export async function runCheckoutRecover(tx: Tx, actor: Actor, input: RecoverInput) {
  requireAdministrator(actor, "close a checkout that cannot be returned normally");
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

export type RequestInput = { itemId: string; quantity: number; purpose: string | null; neededBy: string | null };
export function parseRequestCreate(payload: unknown): RequestInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const quantity = blank(source.quantity) ? 1 : source.quantity;
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item you need." });
  if (!Number.isInteger(quantity) || (quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many you need, 1 or more." });
  if (!blank(source.neededBy) && !isDate(source.neededBy)) issues.push({ path: "neededBy", message: "Enter the date you need it by." });
  if (issues.length) throw validation(issues);
  return { itemId: source.itemId as string, quantity: quantity as number, purpose: text(source.purpose), neededBy: isDate(source.neededBy) ? source.neededBy : null };
}

/** Asks for an item. Nothing is set aside: units are only taken out of the free pool when they are actually handed over. */
export async function runRequestCreate(tx: Tx, actor: Actor, input: RequestInput) {
  // The item is locked, so its lab, its state and its count cannot change between this check and the insert.
  const item = await lockItem(tx, input.itemId);
  await requireLabRead(tx, actor, item.lab_id);
  if (item.kind === "supply" || !item.usable) throw validation([{ path: "itemId", message: "This item cannot be requested." }]);
  if (input.quantity > item.quantity) throw validation([{ path: "quantity", message: `There are only ${item.quantity} of these.` }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into checkout_requests (item_id, quantity, requester_id, purpose, needed_by) values (${item.id}, ${input.quantity}, ${actor.id}, ${input.purpose}, ${input.neededBy}) returning id`),
  )[0]!;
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

/** The requester withdraws a request, or the lab's staff decline what is left of it. What was already handed out stays handed out. */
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
    await requireLabWrite(tx, actor, request.lab_id);
    if (!input.note) throw validation([{ path: "note", message: "Say why the request is being declined." }]);
  }
  if (request.version !== input.expectedVersion) throw stale("request");
  if (request.status !== "pending" && request.status !== "partly_fulfilled") throw conflict("REQUEST_CLOSED", "That request has already been fulfilled or cancelled.");
  await tx.execute(sql`update checkout_requests set status = 'cancelled', closed_by = ${actor.id}, close_note = ${input.note} where id = ${request.id}`);
  await notify(tx, actor, request.requester_id, "request", `Your request for equipment was declined: ${input.note ?? ""}`, "/checkouts", `request-cancel:${request.id}`);
  await audit(tx, actor, "request.cancel", "request", request.id, request.lab_id, { note: input.note });
  return oneRequest(tx, actor, request.id);
}
