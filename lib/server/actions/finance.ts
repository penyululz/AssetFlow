import { sql } from "drizzle-orm";
import { z } from "zod";
import { financeDate, replacementSchema, valuationSchema } from "@/lib/domain/finance";
import { todayIn } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation } from "../errors";
import { requireFinanceOperator } from "../assets/finance";
import { fieldIssues } from "./item-create";
import { inTransit, versionConflict } from "./item-edit";

// A complete revision: null deliberately clears that part. Missing keys cannot
// silently erase either the valuation or the replacement plan.
const save = z.strictObject({
  id: z.uuid(),
  expectedVersion: z.number().int().positive(),
  effectiveFrom: financeDate,
  valuation: valuationSchema.nullable(),
  replacement: replacementSchema.nullable(),
});

export function parseFinance(payload: unknown) {
  const parsed = save.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  const { effectiveFrom, valuation } = parsed.data;
  if (effectiveFrom > todayIn()) {
    throw validation([{ path: "effectiveFrom", message: "Use today or an earlier date for the revision." }]);
  }
  if (valuation && valuation.inServiceOn > effectiveFrom) {
    throw validation([{ path: "valuation.inServiceOn", message: "The asset must be in service by the revision date." }]);
  }
  return parsed.data;
}

export async function runFinance(tx: Tx, actor: Actor, input: ReturnType<typeof parseFinance>, hosted=false) {
  if(!hosted) requireFinanceOperator(actor);
  const item = rows<{
    id: string; lab_id: string; version: number; quantity: number; stock: boolean; inactive: boolean; moving: boolean;
  }>(await tx.execute(sql`
    select id, lab_id, version, quantity, tracking = 'stock' as stock, transit_order_id is not null as moving,
      archived_at is not null or lifecycle <> 'active' as inactive
    from items where id = ${input.id} for update`))[0];
  if (!item) throw notFound("That item no longer exists.");
  if (item.version !== input.expectedVersion) throw versionConflict("item");
  if (item.stock || item.inactive) throw conflict("NOT_ACTIVE", "Choose an active tool or equipment record.");
  if (item.moving) throw inTransit();

  const previous = rows<{ start: string }>(await tx.execute(sql`
    select detail->>'effectiveFrom' as start from audit_events
    where entity = 'asset_finance' and entity_id = ${item.id} and action = 'finance.save'
    order by id desc limit 1`))[0];
  if (previous && input.effectiveFrom < previous.start) {
    throw validation([{ path: "effectiveFrom", message: `Use ${previous.start} or a later date to keep earlier valuations intact.` }]);
  }
  if (!previous && !input.valuation && !input.replacement) {
    throw validation([{ path: "valuation", message: "Enter a valuation or a replacement plan." }]);
  }

  // The item trigger advances its version and publishes the change. The indexed,
  // append-only finance events hold the snapshots separately from general item history.
  const { version } = rows<{ version: number }>(await tx.execute(sql`
    update items set updated_at = now() where id = ${item.id} returning version`))[0]!;
  const detail = {
    formulaVersion: 1, version, quantity: item.quantity, effectiveFrom: input.effectiveFrom,
    valuation: input.valuation, replacement: input.replacement,
  };
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'finance.save', 'asset_finance', ${item.id}, ${item.lab_id}, ${JSON.stringify(detail)}::jsonb)`);
  return { id: item.id, version };
}
