import { sql } from "drizzle-orm";
import { z } from "zod";
import { calculateDepreciation, financeDate, replacementStatus, type Replacement, type Valuation } from "@/lib/domain/finance";
import { todayIn } from "@/lib/domain/weeks";
import { timeZone } from "@/lib/domain/zone";
import type { Actor } from "../auth";
import { rows, snapshot, type Db } from "../db";
import { forbidden, notFound, validation } from "../errors";
import {requirePermission,type Principal} from "../principal";
import { LOCAL_WORKSPACE_ID } from "../local-workspace";
import { iso } from "../query-helpers";
import { fieldIssues } from "../actions/item-create";

export function requireFinanceOperator(actor: Actor) {
  if (actor.id !== LOCAL_WORKSPACE_ID) throw forbidden("Only the local workspace can access financial records.");
}

type Revision = {
  formulaVersion: 1;
  version: number;
  quantity: number;
  effectiveFrom: string;
  valuation: Valuation | null;
  replacement: Replacement | null;
};

const itemQuery = z.strictObject({
  item: z.uuid(),
  asOf: financeDate.optional(),
  revision: z.number().int().positive().optional(),
});

/** Select the last revision effective on a calendar day, or replay a specific saved revision. */
export async function getFinance(db: Db, actor: Actor, query: z.input<typeof itemQuery>,p?:Principal) {
  if(p?.kind!=="account") requireFinanceOperator(actor);
  const parsed = itemQuery.safeParse(query);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  const { item, asOf = todayIn(), revision } = parsed.data;

  return snapshot(db, async tx => {
    const asset = rows<{
      id: string; labId:string; version: number; quantity: number; retiredOn: string | null; purchaseDate: string | null;
      unitCostMinor: number | null; currency: string | null;
    }>(await tx.execute(sql`
      select i.id,i.lab_id as "labId", i.version, i.quantity, to_char(i.retired_at at time zone ${timeZone()}, 'YYYY-MM-DD') as "retiredOn",
        to_char(i.purchase_date, 'YYYY-MM-DD') as "purchaseDate",
        (to_jsonb(i)->>'unit_cost_minor')::float8 as "unitCostMinor", to_jsonb(i)->>'currency' as currency
      from items i where i.id = ${item} and i.tracking <> 'stock'`))[0];
    if(p?.kind==="account") requirePermission(p,"finance.view",asset?.labId??null);
    if (!asset) throw notFound("Choose an existing tool or equipment record.");

    const history = rows<{ savedAt: string; detail: Revision }>(await tx.execute(sql`
      select ${iso("at")} as "savedAt", detail from audit_events
      where entity = 'asset_finance' and entity_id = ${asset.id} and action = 'finance.save' order by id desc`));
    const selected = history.find(({ detail }) => detail.effectiveFrom <= asOf &&
      (revision === undefined || detail.version === revision))?.detail ?? null;
    if (revision !== undefined && !selected) throw notFound("That revision was not available on the chosen date.");
    if (selected && selected.formulaVersion !== 1) throw new Error("Unknown finance calculation version.");

    // Purchasing suggests a starting cost only. Never recalculate a saved basis from a live price.
    const total = asset.unitCostMinor === null ? null : asset.unitCostMinor * asset.quantity;
    const suggestedCost = total !== null && Number.isSafeInteger(total) && asset.currency
      ? { originalCostMinor: total, currency: asset.currency } : null;
    return {
      asset, suggestedCost, asOf, selected,
      history: history.map(({ savedAt, detail }) => ({ savedAt, version: detail.version, effectiveFrom: detail.effectiveFrom })),
      quantityChanged: selected !== null && selected.quantity !== asset.quantity,
      calculation: selected?.valuation ? calculateDepreciation(selected.valuation, asOf, asset.retiredOn ?? undefined) : null,
      replacementStatus: selected?.replacement ? replacementStatus(selected.replacement, asOf) : null,
    };
  });
}

const listQuery = z.strictObject({
  lab: z.uuid().optional(),
  from: financeDate.optional(),
  through: financeDate.optional(),
}).refine(q => !q.from || !q.through || q.from <= q.through, { path: ["through"], message: "Choose an end date on or after the start." });

/** Current register, filtered by planned replacement date. Never add different currencies together. */
export async function listReplacements(db: Db, actor: Actor, query: z.input<typeof listQuery> = {},p?:Principal) {
  if(p?.kind!=="account") requireFinanceOperator(actor);
  else {
    if(!query.lab) throw forbidden("Choose a site.");
    requirePermission(p,"finance.view",query.lab);
  }
  const parsed = listQuery.safeParse(query);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  const { lab, from, through } = parsed.data;
  const today = todayIn();
  const plans = rows<{
    id: string; tag: string; name: string; labId: string; plan: Replacement; quantityChanged: boolean;
  }>(await db.execute(sql`
    with latest as (
      select distinct on (entity_id) entity_id, detail->'replacement' as plan, (detail->>'quantity')::int as quantity
      from audit_events where entity = 'asset_finance' and action = 'finance.save'
      order by entity_id, id desc
    )
    select i.id, i.tag, n.name, i.lab_id as "labId", f.plan, i.quantity <> f.quantity as "quantityChanged"
    from latest f join items i on i.id = f.entity_id::uuid join item_names n on n.id = i.name_id
    join labs l on l.id = i.lab_id
    where i.archived_at is null and l.archived_at is null and i.lifecycle = 'active'
      and f.plan->>'targetDate' is not null
      ${lab ? sql`and i.lab_id = ${lab}` : sql``}
      ${from ? sql`and f.plan->>'targetDate' >= ${from}` : sql``}
      ${through ? sql`and f.plan->>'targetDate' <= ${through}` : sql``}
    order by f.plan->>'targetDate', i.tag, i.id`));
  const totals = new Map<string, bigint>();
  let unpriced = 0;
  for (const { plan: { budget } } of plans) {
    if (!budget) unpriced++;
    else totals.set(budget.currency, (totals.get(budget.currency) ?? 0n) + BigInt(budget.amountMinor));
  }
  return {
    today, unpriced,
    replacements: plans.map(row => ({ ...row, status: replacementStatus(row.plan, today) })),
    // Decimal strings keep the sum exact even if it exceeds Number.MAX_SAFE_INTEGER.
    totals: Array.from(totals, ([currency, amount]) => ({ currency, amountMinor: amount.toString() })),
  };
}
