/**
 * Parts and accessories: an item fitted in, or attached to, another item (a memory module in a PC,
 * a lens on a camera, a probe set kept with an oscilloscope).
 *
 * A fitted item keeps its own record, tag, assessments and history. It goes where its parent goes: a
 * database trigger moves it to the parent's lab whenever the parent moves. While it is fitted it cannot
 * be moved, sent, handed out, retired or archived on its own; take it out first.
 */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue as FieldIssue } from "../errors";
import { lockChain, partsGuard, requireChainAtHome } from "../guards";
import { requireLabRead } from "../inventory";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export type Part = { id: string; tag: string; name: string; kind: string; tracking: string; quantity: number; version: number; lifecycle: string; archived: boolean };
export type PartsView = { parent: { id: string; tag: string; name: string } | null; parts: Part[] };

/** What an item is fitted in, and what is fitted in it. */
export async function getParts(tx: Tx, actor: Actor, itemId: string): Promise<PartsView> {
  const item = rows<{ lab_id: string; parent_id: string | null }>(await tx.execute(sql`select lab_id, parent_id from items where id = ${itemId}`))[0];
  if (!item) throw notFound("That item no longer exists.");
  await requireLabRead(tx, actor, item.lab_id);
  const parent = item.parent_id
    ? (rows<{ id: string; tag: string; name: string }>(await tx.execute(sql`select i.id, i.tag, n.name from items i join item_names n on n.id = i.name_id where i.id = ${item.parent_id}`))[0] ?? null)
    : null;
  const parts = rows<Part>(
    await tx.execute(sql`
      select i.id, i.tag, n.name, i.kind, i.tracking, i.quantity, i.version, i.lifecycle, (i.archived_at is not null) as archived
      from items i join item_names n on n.id = i.name_id where i.parent_id = ${itemId} order by i.tag`),
  );
  return { parent, parts };
}

/** Refuses an operation on an item that is fitted in another one. Call with the item row locked. */
export async function requireDetached(tx: Tx, itemId: string, what: string): Promise<void> {
  const parent = rows<{ tag: string }>(await tx.execute(sql`select p.tag from items i join items p on p.id = i.parent_id where i.id = ${itemId}`))[0];
  if (parent) throw conflict("ATTACHED", `This item is fitted in ${parent.tag}, so it cannot be ${what} on its own. Take it out of ${parent.tag} first, or ${what === "handed out" ? "hand out" : what === "sent" ? "send" : what === "moved" ? "move" : "deal with"} ${parent.tag} itself.`);
}

/** Refuses retiring or archiving an item that still has other items fitted in it. Call with the item row locked. */
export async function requireNoParts(tx: Tx, itemId: string): Promise<void> {
  const count = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from items where parent_id = ${itemId}`))[0]!.n;
  if (count > 0) throw conflict("HAS_PARTS", `${count} ${count === 1 ? "item is" : "items are"} fitted in this one. Take ${count === 1 ? "it" : "them"} out first, so ${count === 1 ? "it is" : "they are"} not lost with it.`);
}

type Locked = { id: string; lab_id: string; tag: string; kind: string; tracking: string; version: number; parent_id: string | null; usable: boolean; in_transit: boolean };
async function lockItems(tx: Tx, ids: string[]): Promise<Map<string, Locked>> {
  // Always in id order, so two people fitting items into each other cannot deadlock.
  const found = rows<Locked>(
    await tx.execute(sql`
      select id, lab_id, tag, kind, tracking, version, parent_id, (archived_at is null and lifecycle = 'active') as usable, transit_order_id is not null as in_transit
      from items where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) order by id for update`),
  );
  return new Map(found.map((item) => [item.id, item]));
}
const audit = (tx: Tx, actor: Actor, action: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'item', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);

// ---- item.attach ------------------------------------------------------------

export type AttachInput = { id: string; expectedVersion: number; parentId: string };
export function parseAttach(payload: unknown): AttachInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That item no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (!isUuid(source.parentId)) issues.push({ path: "parentId", message: "Choose the item it is fitted in." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, parentId: source.parentId as string };
}

/** Records that an item is fitted in another item of the same lab. */
export async function runAttach(tx: Tx, actor: Actor, input: AttachInput) {
  if (input.id === input.parentId) throw validation([{ path: "parentId", message: "An item cannot be fitted in itself." }]);
  // The guard comes before any row lock: with it held, nobody else can change what is fitted in what, or hand out
  // or send equipment, so the checks below are still true when the new link is written.
  await partsGuard(tx);
  const locked = await lockItems(tx, [input.id, input.parentId]);
  const item = locked.get(input.id);
  const parent = locked.get(input.parentId);
  if (!item) throw notFound("That item no longer exists.");
  await requireLabWrite(tx, actor, item.lab_id);
  if (item.version !== input.expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this item. Review the latest version before saving again.");
  if (!parent || parent.lab_id !== item.lab_id || !parent.usable || parent.kind === "supply" || parent.tracking !== "individual") {
    throw validation([{ path: "parentId", message: "Choose one individual piece of equipment that is in use in the same site." }]);
  }
  if (item.kind === "supply") throw validation([{ path: "id", message: "Supplies are used up, not fitted. Record a stock movement instead." }]);
  if (!item.usable) throw conflict("NOT_ACTIVE", `${item.tag} is archived or no longer in service.`);
  if (item.in_transit || parent.in_transit) throw conflict("IN_TRANSIT", "One of these items is on a transfer that has not been received yet.");
  if (item.parent_id) throw conflict("ATTACHED", `${item.tag} is already fitted in another item. Take it out of that one first.`);
  const out = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from checkouts where item_id = ${item.id} and status = 'active'`))[0]!.n;
  if (out > 0) throw conflict("CHECKED_OUT", `${item.tag} is checked out. Record its return first.`);
  // No loops: the item must not already contain, at any depth, the item it is being fitted in.
  const loop = rows<{ id: string }>(
    await tx.execute(sql`
      with recursive up as (
        select id, parent_id from items where id = ${parent.id}
        union select i.id, i.parent_id from items i join up on i.id = up.parent_id)
      select id from up where id = ${item.id}`),
  )[0];
  if (loop) throw validation([{ path: "parentId", message: `${parent.tag} is itself fitted in ${item.tag}, so this would go round in a circle.` }]);
  // The equipment it is going into, and whatever that is fitted in, must be here: not out on loan, not on a transfer.
  requireChainAtHome(await lockChain(tx, parent.id));
  await tx.execute(sql`update items set parent_id = ${parent.id} where id = ${item.id}`);
  await audit(tx, actor, "item.attach", item.id, item.lab_id, { parentId: parent.id, parentTag: parent.tag });
  return { itemId: item.id, parentId: parent.id, ...(await getParts(tx, actor, item.id)) };
}

// ---- item.detach ------------------------------------------------------------

export type DetachInput = { id: string; expectedVersion: number; note: string | null };
export function parseDetach(payload: unknown): DetachInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That item no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, note: typeof source.note === "string" ? tidyName(source.note).slice(0, 500) || null : null };
}

/** Records that an item has been taken out of the item it was fitted in. It stays in the same lab, on its own. */
export async function runDetach(tx: Tx, actor: Actor, input: DetachInput) {
  await partsGuard(tx);
  const item = (await lockItems(tx, [input.id])).get(input.id);
  if (!item) throw notFound("That item no longer exists.");
  await requireLabWrite(tx, actor, item.lab_id);
  if (item.version !== input.expectedVersion) throw conflict("VERSION_CONFLICT", "Someone else changed this item. Review the latest version before saving again.");
  if (!item.parent_id) throw conflict("NOT_ATTACHED", `${item.tag} is not fitted in anything.`);
  // While its equipment is on loan or on a transfer the part is away with it: it cannot be recorded as taken out here.
  requireChainAtHome(await lockChain(tx, item.id), item.id);
  await tx.execute(sql`update items set parent_id = null where id = ${item.id}`);
  await audit(tx, actor, "item.detach", item.id, item.lab_id, { parentId: item.parent_id, note: input.note });
  return { itemId: item.id, parentId: null, ...(await getParts(tx, actor, item.id)) };
}
