import { placeChoice, storedPlace } from "@/lib/domain/whole-site";
import { requireDetached, requireNoParts } from "./parts";
import { partsGuard, placesGuard, requireNoSeats } from "../guards";
import { requireNotCheckedOut } from "../checkouts";
import { resolveCustom } from "../custom-fields";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { isIpAddress } from "@/lib/domain/ip";
import { tidyName } from "@/lib/domain/names";
import { requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { AppError, conflict, notFound, validation, type Issue } from "../errors";
import { getItemRow, type ItemRow } from "../inventory";
import { auditPlace, checkPlace } from "../places";
import { detailFields, duplicateTag, fieldIssues, resolveName, tagOwner } from "./item-create";
import { resolveProductType } from "./reference";

export const versionConflict = (what: string) =>
  conflict("VERSION_CONFLICT", `Someone else changed this ${what}. Review the latest version before saving again.`);

const updateShape = z.object({
  id: z.uuid("That item no longer exists."),
  expectedVersion: z.number("The page is out of date. Reload and try again.").int(),
  ...detailFields,
});
export type ItemUpdateInput = z.infer<typeof updateShape>;

export function parseItemUpdate(payload: unknown): ItemUpdateInput {
  const parsed = updateShape.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  const data = { ...parsed.data, name: tidyName(parsed.data.name) };
  const issues: Issue[] = [];
  if (!data.name) issues.push({ path: "name", message: "Enter the item name." });
  else if (data.name.length > 120) issues.push({ path: "name", message: "Use 120 characters or fewer." });
  if (data.ipAddress && !isIpAddress(data.ipAddress)) issues.push({ path: "ipAddress", message: "IP address must be IPv4 or IPv6." });
  if (data.quantity !== undefined && data.quantity < 1) issues.push({ path: "quantity", message: "A grouped quantity must be 1 or more." });
  if (issues.length) throw validation(issues);
  return data;
}

type Current = { place_id: string | null; whole_site: boolean; custom: Record<string, string> | null; product_type_id: string | null; id: string; lab_id: string; tracking: string; quantity: number; tag: string; version: number; archived: boolean; in_transit: boolean; lifecycle: string };

export const inTransit = () => conflict("IN_TRANSIT", "This item is on a transfer that has not been received yet. Receive or cancel the transfer first.");

async function lockItem(tx: Tx, id: string): Promise<Current> {
  const found = rows<Current>(
    await tx.execute(sql`select place_id, whole_site, custom, product_type_id, id, lab_id, tracking, quantity, tag, version, archived_at is not null as archived, transit_order_id is not null as in_transit, lifecycle from items where id = ${id} for update`),
  )[0];
  if (!found) throw notFound("That item no longer exists.");
  return found;
}

export async function runItemUpdate(tx: Tx, actor: Actor, input: ItemUpdateInput): Promise<{ item: ItemRow }> {
  // Lock order: the places guard comes before the item row, as for item.place.
  if (input.placeId !== undefined) await placesGuard(tx);
  const current = await lockItem(tx, input.id);
  await requireLabWrite(tx, actor, current.lab_id);
  if (current.version !== input.expectedVersion) throw versionConflict("item");
  // Not sent means unchanged; blank means not recorded; "site" means anywhere in the site.
  const before = placeChoice(current.place_id, current.whole_site);
  const choice = input.placeId === undefined ? before : input.placeId;
  const { placeId, wholeSite } = storedPlace(choice);
  if (placeId && placeId !== current.place_id) await checkPlace(tx, placeId, current.lab_id);

  const nameId = await resolveName(tx, actor, input.name);
  // Not sent means unchanged; an explicit choice is validated; the item's own archived type is still accepted.
  const productTypeId = input.productTypeId === undefined ? current.product_type_id : await resolveProductType(tx, input.productTypeId, current.product_type_id);
  // An edit that leaves the answers out keeps them. But if the classification changes, the answers the new one
  // requires are checked against what is stored, so reclassifying cannot skip a required field.
  const reclassified = productTypeId !== current.product_type_id;
  const custom = await resolveCustom(tx, productTypeId, input.custom ?? (reclassified ? (current.custom ?? {}) : undefined), current.custom);
  const tag = input.tag ?? current.tag; // a tag is never blanked: it stays until replaced
  if (tag.toLowerCase() !== current.tag.toLowerCase()) {
    // The item may take back a tag it had before; nobody else's.
    const owner = await tagOwner(tx, tag);
    if (owner && owner.id !== input.id) throw duplicateTag(tag, owner);
  }
  // Only a group's count is edited here. Individual assets are always 1; stock moves through the ledger.
  const quantity = current.tracking === "group" ? (input.quantity ?? current.quantity) : current.quantity;
  if (current.in_transit && quantity !== current.quantity) {
    throw conflict("IN_TRANSIT", "This group is on a transfer, which records how many were sent. Its count cannot change until the transfer is received or resolved.", [
      { path: "quantity", message: "The count cannot change while the group is on a transfer." },
    ]);
  }
  // A group cannot be counted down below what is in people's hands.
  if (quantity < current.quantity) await requireNotCheckedOut(tx, current, current.quantity - quantity);
  const specs = Object.entries(input.specs ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");

  await tx.execute(sql`
    update items set name_id = ${nameId}, tag = ${tag}, quantity = ${quantity},
      location = ${input.location ?? null}, model = ${input.model ?? null}, serial = ${input.serial ?? null},
      purchase_date = ${input.purchaseDate ?? null}, notes = ${input.notes ?? null}, teaching_use = ${input.teachingUse ?? null},
      core_role = ${input.coreRole ?? null}, specs = ${specs.length ? JSON.stringify(Object.fromEntries(specs)) : null}::jsonb,
      ip_address = ${input.ipAddress ?? null}, anydesk_id = ${input.anydeskId ?? null}, product_type_id = ${productTypeId}, custom = ${custom ? JSON.stringify(custom) : null}::jsonb,
      place_id = ${placeId}, whole_site = ${wholeSite}
    where id = ${input.id}`);
  await auditPlace(tx, actor, { id: input.id, labId: current.lab_id }, before, choice);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.update', 'item', ${input.id}, ${current.lab_id}, ${JSON.stringify({ tag, name: input.name, quantity })}::jsonb)`);
  return { item: (await getItemRow(tx, input.id))! };
}

// `expectedVersion` is the version of the item as the person saw it. When it is sent, a record that has changed since is not archived or restored.
const idShape = z.object({ id: z.uuid("That item no longer exists."), expectedVersion: z.number("The page is out of date. Reload and try again.").int().optional() });
export type ItemIdInput = z.infer<typeof idShape>;
export function parseItemId(payload: unknown): ItemIdInput {
  const parsed = idShape.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  return parsed.data;
}

/** Archive (also used by Undo after adding) and restore. The tag stays reserved either way. */
async function setArchived(tx: Tx, actor: Actor, id: string, archived: boolean, expectedVersion?: number): Promise<{ item: ItemRow }> {
  await partsGuard(tx);
  const current = await lockItem(tx, id);
  await requireLabWrite(tx, actor, current.lab_id);
  if (expectedVersion !== undefined && current.version !== expectedVersion) throw versionConflict("item");
  if (archived && current.in_transit) throw inTransit();
  if (archived) await requireNotCheckedOut(tx, current);
  if (archived) await requireDetached(tx, current.id, "archived");
  if (archived) await requireNoParts(tx, current.id);
  if (current.archived !== archived) {
    await tx.execute(sql`update items set archived_at = ${archived ? sql`now()` : sql`null`} where id = ${id}`);
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, ${archived ? "item.archive" : "item.restore"}, 'item', ${id}, ${current.lab_id}, ${JSON.stringify({ tag: current.tag })}::jsonb)`);
  }
  return { item: (await getItemRow(tx, id))! };
}
export const runItemArchive = (tx: Tx, actor: Actor, input: ItemIdInput) => setArchived(tx, actor, input.id, true, input.expectedVersion);
export const runItemRestore = (tx: Tx, actor: Actor, input: ItemIdInput) => setArchived(tx, actor, input.id, false, input.expectedVersion);

// ---- item.transfer ----------------------------------------------------------

const transferShape = z.object({
  id: z.uuid("That item no longer exists."),
  expectedVersion: z.number("The page is out of date. Reload and try again.").int(),
  toLabId: z.uuid("Choose the site to move it to."),
  note: z.preprocess((value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") || undefined : (value ?? undefined)), z.string().max(300, "Use 300 characters or fewer.").optional()),
});
export type ItemTransferInput = z.infer<typeof transferShape>;
export function parseItemTransfer(payload: unknown): ItemTransferInput {
  const parsed = transferShape.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  return parsed.data;
}

/** Moves an item to another lab. Its tag, identity, history and any open work travel with it. */
export async function runItemTransfer(tx: Tx, actor: Actor, input: ItemTransferInput): Promise<{ item: ItemRow }> {
  await partsGuard(tx);
  const current = await lockItem(tx, input.id);
  await requireLabWrite(tx, actor, current.lab_id);
  if (current.lab_id === input.toLabId) throw validation([{ path: "toLabId", message: "The item is already in that site." }]);
  const target = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from labs where id = ${input.toLabId}`))[0];
  if (!target || target.archived) throw validation([{ path: "toLabId", message: "Choose a site that is in use." }]);
  await requireLabWrite(tx, actor, input.toLabId);
  if (current.version !== input.expectedVersion) throw versionConflict("item");
  if (current.archived) throw conflict("ARCHIVED", "This item is archived. Restore it before moving it.");
  if (current.in_transit) throw inTransit();
  await requireNotCheckedOut(tx, current);
  await requireDetached(tx, current.id, "moved");
  await requireNoSeats(tx, current.id);
  if (current.lifecycle !== "active") throw conflict("NOT_ACTIVE", "This item is retired or disposed of and cannot be moved.");

  await tx.execute(sql`update items set lab_id = ${input.toLabId} where id = ${input.id}`);
  await tx.execute(sql`
    insert into transfers (item_id, from_lab_id, to_lab_id, quantity, note, actor_id)
    values (${input.id}, ${current.lab_id}, ${input.toLabId}, ${current.quantity}, ${input.note ?? null}, ${actor.id})`);
  // Recorded against both labs, so each lab's activity shows the move.
  for (const labId of [current.lab_id, input.toLabId]) {
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, ${labId === input.toLabId ? "item.transfer" : "item.transferOut"}, 'item', ${input.id}, ${labId},
        ${JSON.stringify({ tag: current.tag, from: current.lab_id, to: input.toLabId, note: input.note ?? null })}::jsonb)`);
  }
  return { item: (await getItemRow(tx, input.id))! };
}

// ---- item.retire ------------------------------------------------------------

const retireShape = z.object({
  id: z.uuid("That item no longer exists."),
  lifecycle: z.enum(["active", "retired", "disposed"], "Choose retired, disposed or back in use."),
  reason: z.preprocess((value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value), z.string("Say why, for example Beyond repair.").min(1, "Say why, for example Beyond repair.").max(300, "Use 300 characters or fewer.")),
});
export type ItemRetireInput = z.infer<typeof retireShape>;
export function parseItemRetire(payload: unknown): ItemRetireInput {
  const parsed = retireShape.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  return parsed.data;
}

/**
 * Retires or disposes of an item: a recorded end of its working life. The record, its tag and its
 * history stay. Bringing an item back into use is an administrator's correction.
 */
export async function runItemRetire(tx: Tx, actor: Actor, input: ItemRetireInput): Promise<{ item: ItemRow }> {
  const current = await lockItem(tx, input.id);
  await requireLabWrite(tx, actor, current.lab_id);
  if (input.lifecycle === "active" && actor.role !== "administrator") {
    throw new AppError(403, "FORBIDDEN", "Only an administrator can bring a retired item back into use.");
  }
  if (current.in_transit) throw inTransit();
  if (input.lifecycle !== "active") await requireNotCheckedOut(tx, current);
  if (input.lifecycle !== "active") await requireDetached(tx, current.id, "retired");
  if (input.lifecycle !== "active") await requireNoParts(tx, current.id);
  if (current.tracking === "stock" && input.lifecycle !== "active" && current.quantity > 0) {
    throw conflict("HAS_STOCK", "This supply still has stock. Record its disposal as a stock movement first.");
  }
  await tx.execute(sql`
    update items set lifecycle = ${input.lifecycle}, retire_reason = ${input.lifecycle === "active" ? null : input.reason},
      retired_at = ${input.lifecycle === "active" ? sql`null` : sql`now()`} where id = ${input.id}`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.retire', 'item', ${input.id}, ${current.lab_id}, ${JSON.stringify({ tag: current.tag, lifecycle: input.lifecycle, reason: input.reason })}::jsonb)`);
  return { item: (await getItemRow(tx, input.id))! };
}
