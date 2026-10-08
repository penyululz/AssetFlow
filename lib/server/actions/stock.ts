import { sql } from "drizzle-orm";
import { requireLabWrite } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { getItemRow, type ItemRow } from "../inventory";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cleanNote = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 300) || null : null);

export type MoveInput = { itemId: string; quantity: number; note: string | null };

export function parseMove(payload: unknown): MoveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (typeof source.itemId !== "string" || !UUID.test(source.itemId)) issues.push({ path: "itemId", message: "That item no longer exists." });
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 1 || (source.quantity as number) > 1_000_000) {
    issues.push({ path: "quantity", message: "Enter a whole number of 1 or more." });
  }
  if (issues.length) throw validation(issues);
  return { itemId: source.itemId as string, quantity: source.quantity as number, note: cleanNote(source.note) };
}

export type AdjustInput = { itemId: string; countedQuantity: number; note: string };

export function parseAdjust(payload: unknown): AdjustInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const note = cleanNote(source.note);
  const issues: Issue[] = [];
  if (typeof source.itemId !== "string" || !UUID.test(source.itemId)) issues.push({ path: "itemId", message: "That item no longer exists." });
  if (!Number.isInteger(source.countedQuantity) || (source.countedQuantity as number) < 0 || (source.countedQuantity as number) > 1_000_000) {
    issues.push({ path: "countedQuantity", message: "Enter the counted quantity as a whole number, 0 or more." });
  }
  if (!note) issues.push({ path: "note", message: "Say why the count is being corrected, for example Stock count 08-Oct." });
  if (issues.length) throw validation(issues);
  return { itemId: source.itemId as string, countedQuantity: source.countedQuantity as number, note: note! };
}

export type Locked = { lab_id: string; tracking: string; quantity: number; stock_unit: string | null; archived: boolean; lifecycle: string; name_id: string };

/** Locks the supply row, so two movements on one item are applied one after the other. */
export async function lockSupply(tx: Tx, actor: Actor, itemId: string): Promise<Locked> {
  const item = rows<Locked>(
    await tx.execute(sql`select lab_id, tracking, quantity, stock_unit, archived_at is not null as archived, lifecycle, name_id from items where id = ${itemId} for update`),
  )[0];
  if (!item) throw notFound("That item no longer exists.");
  await requireLabWrite(tx, actor, item.lab_id);
  if (item.tracking !== "stock") throw conflict("NOT_STOCK", "Only supplies have stock to receive or use.");
  if (item.lifecycle !== "active") throw conflict("NOT_ACTIVE", "This supply is retired. Bring it back into use before moving stock.");
  if (item.archived) throw conflict("ARCHIVED", "This supply is archived. Restore it before moving stock.");
  return item;
}

export async function recordMovement(tx: Tx, actor: Actor, itemId: string, labId: string, kind: string, delta: number, balance: number, note: string | null) {
  await tx.execute(sql`update items set quantity = ${balance} where id = ${itemId}`);
  await tx.execute(sql`
    insert into stock_movements (item_id, kind, delta, balance_after, note, actor_id) values (${itemId}, ${kind}, ${delta}, ${balance}, ${note}, ${actor.id})`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, ${`stock.${kind}`}, 'item', ${itemId}, ${labId}, ${JSON.stringify({ delta, balance, note })}::jsonb)`);
  return { item: (await getItemRow(tx, itemId)) as ItemRow };
}

export async function runReceive(tx: Tx, actor: Actor, input: MoveInput) {
  const item = await lockSupply(tx, actor, input.itemId);
  return recordMovement(tx, actor, input.itemId, item.lab_id, "receive", input.quantity, item.quantity + input.quantity, input.note);
}

export async function runUse(tx: Tx, actor: Actor, input: MoveInput) {
  const item = await lockSupply(tx, actor, input.itemId);
  if (input.quantity > item.quantity) {
    const unit = item.stock_unit ?? "units";
    throw conflict("INSUFFICIENT_STOCK", `Only ${item.quantity} ${unit} are in stock. You cannot use ${input.quantity}.`, [
      { path: "quantity", message: `Only ${item.quantity} ${unit} are in stock.` },
    ]);
  }
  return recordMovement(tx, actor, input.itemId, item.lab_id, "use", -input.quantity, item.quantity - input.quantity, input.note);
}

export async function runAdjust(tx: Tx, actor: Actor, input: AdjustInput) {
  const item = await lockSupply(tx, actor, input.itemId);
  return recordMovement(tx, actor, input.itemId, item.lab_id, "adjust", input.countedQuantity - item.quantity, input.countedQuantity, input.note);
}

export const insufficient = (have: number, unit: string, want: number, verb: string) =>
  conflict("INSUFFICIENT_STOCK", `Only ${have} ${unit} are in stock. You cannot ${verb} ${want}.`, [{ path: "quantity", message: `Only ${have} ${unit} are in stock.` }]);

/** Stock that has left for good (expired, broken, written off). A reason is required. */
export async function runDispose(tx: Tx, actor: Actor, input: MoveInput) {
  if (!input.note) throw validation([{ path: "note", message: "Say why it is being disposed of, for example Expired." }]);
  const item = await lockSupply(tx, actor, input.itemId);
  if (input.quantity > item.quantity) throw insufficient(item.quantity, item.stock_unit ?? "units", input.quantity, "dispose of");
  return recordMovement(tx, actor, input.itemId, item.lab_id, "dispose", -input.quantity, item.quantity - input.quantity, input.note);
}
