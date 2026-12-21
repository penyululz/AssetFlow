import { sql } from "drizzle-orm";
import { can } from "@/lib/domain/permissions";
import { rows, type Tx } from "../db";
import { forbidden } from "../errors";
import { requirePermission, type Principal } from "../principal";
import type { RepairTotal, WorkOrder } from "./issues";

export type RepairCostEntry = { note: string; actor: string; at: string; labourMinor: number; partsMinor: number; currency: string | null };
export type RepairCosts = { canEdit: boolean; entries: RepairCostEntry[] | null; totals: RepairTotal[] | null };

/**
 * Labour and parts on one work order, for someone who may see or record them at its site. Repair access alone gives
 * neither: figures need finance.view, a new entry needs finance.edit. Null when the person may do neither.
 * An entry is never changed afterwards; a late invoice or correction is a further entry, counted in the totals.
 */
export function repairCosts(p: Principal, order: Pick<WorkOrder, "labId" | "serviceEvents" | "repairTotals">): RepairCosts | null {
  const local = p.kind !== "account";
  const view = local || can(p.grants, "finance.view", order.labId);
  const canEdit = local || can(p.grants, "finance.edit", order.labId);
  if (!view && !canEdit) return null;
  if (!view) return { canEdit, entries: null, totals: null };
  const entries = order.serviceEvents.filter((e) => e.kind === "cost")
    .map(({ note, actor, at, labourMinor, partsMinor, currency }) => ({ note, actor, at, labourMinor, partsMinor, currency }));
  return { canEdit, entries, totals: order.repairTotals };
}

/** A cost entry on a hosted work order also needs finance.edit at its site. Other service steps need repair access only. */
export async function checkServiceCost(tx: Tx, p: Principal, input: { id: string; kind: string }) {
  if (p.kind !== "account" || input.kind !== "cost") return;
  const lab = rows<{ lab: string }>(await tx.execute(sql`select i.lab_id as lab from work_orders w join items i on i.id=w.item_id where w.id=${input.id}`))[0]?.lab;
  if (!lab) throw forbidden("Order unavailable.", "NOT_ALLOWED");
  requirePermission(p, "finance.edit", lab);
}

/** The site of an item a schedule is for, locked as the save locks it. */
export async function scheduleSite(tx: Tx, input: { itemId: string }) {
  return rows<{ lab: string }>(await tx.execute(sql`select lab_id as lab from items where id=${input.itemId} for update`))[0]?.lab ?? null;
}

/** Schedules name the site's equipment, so managing them also needs to see that site's assets. */
export async function checkScheduler(_tx: Tx, p: Principal, input: { itemId: string }) {
  if (p.kind !== "account") return;
  const lab = rows<{ lab: string }>(await _tx.execute(sql`select lab_id as lab from items where id=${input.itemId}`))[0]?.lab;
  if (!lab) throw forbidden("Asset unavailable.", "NOT_ALLOWED");
  requirePermission(p, "inventory.view", lab);
}
