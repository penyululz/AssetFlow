import { sql } from "drizzle-orm";
import { z } from "zod";
import { isIpAddress } from "@/lib/domain/ip";
import { tidyName } from "@/lib/domain/names";
import { requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { getItemRow, type ItemRow } from "../inventory";
import { detailFields, duplicateTag, fieldIssues, resolveName, tagOwner } from "./item-create";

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

type Current = { id: string; lab_id: string; tracking: string; quantity: number; tag: string; version: number; archived: boolean };

async function lockItem(tx: Tx, id: string): Promise<Current> {
  const found = rows<Current>(
    await tx.execute(sql`select id, lab_id, tracking, quantity, tag, version, archived_at is not null as archived from items where id = ${id} for update`),
  )[0];
  if (!found) throw notFound("That item no longer exists.");
  return found;
}

export async function runItemUpdate(tx: Tx, actor: Actor, input: ItemUpdateInput): Promise<{ item: ItemRow }> {
  const current = await lockItem(tx, input.id);
  await requireLabWrite(tx, actor, current.lab_id);
  if (current.version !== input.expectedVersion) throw versionConflict("item");

  const nameId = await resolveName(tx, actor, input.name);
  const tag = input.tag ?? current.tag; // a tag is never blanked: it stays until replaced
  if (tag.toLowerCase() !== current.tag.toLowerCase()) {
    const owner = await tagOwner(tx, tag);
    if (owner) throw duplicateTag(tag, owner);
  }
  // Only a group's count is edited here. Individual assets are always 1; stock moves through the ledger.
  const quantity = current.tracking === "group" ? (input.quantity ?? current.quantity) : current.quantity;
  const specs = Object.entries(input.specs ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");

  await tx.execute(sql`
    update items set name_id = ${nameId}, tag = ${tag}, quantity = ${quantity},
      location = ${input.location ?? null}, model = ${input.model ?? null}, serial = ${input.serial ?? null},
      purchase_date = ${input.purchaseDate ?? null}, notes = ${input.notes ?? null}, teaching_use = ${input.teachingUse ?? null},
      core_role = ${input.coreRole ?? null}, specs = ${specs.length ? JSON.stringify(Object.fromEntries(specs)) : null}::jsonb,
      ip_address = ${input.ipAddress ?? null}, anydesk_id = ${input.anydeskId ?? null}
    where id = ${input.id}`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.update', 'item', ${input.id}, ${current.lab_id}, ${JSON.stringify({ tag, name: input.name, quantity })}::jsonb)`);
  return { item: (await getItemRow(tx, input.id))! };
}

const idShape = z.object({ id: z.uuid("That item no longer exists.") });
export type ItemIdInput = z.infer<typeof idShape>;
export function parseItemId(payload: unknown): ItemIdInput {
  const parsed = idShape.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  return parsed.data;
}

/** Archive (also used by Undo after adding) and restore. The tag stays reserved either way. */
async function setArchived(tx: Tx, actor: Actor, id: string, archived: boolean): Promise<{ item: ItemRow }> {
  const current = await lockItem(tx, id);
  await requireLabWrite(tx, actor, current.lab_id);
  if (current.archived !== archived) {
    await tx.execute(sql`update items set archived_at = ${archived ? sql`now()` : sql`null`} where id = ${id}`);
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
      values (${actor.id}, ${archived ? "item.archive" : "item.restore"}, 'item', ${id}, ${current.lab_id}, ${JSON.stringify({ tag: current.tag })}::jsonb)`);
  }
  return { item: (await getItemRow(tx, id))! };
}
export const runItemArchive = (tx: Tx, actor: Actor, input: ItemIdInput) => setArchived(tx, actor, input.id, true);
export const runItemRestore = (tx: Tx, actor: Actor, input: ItemIdInput) => setArchived(tx, actor, input.id, false);
