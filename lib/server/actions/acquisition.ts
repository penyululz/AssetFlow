import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { fieldIssues } from "./item-create";

const optional = (max: number) => z.string().trim().max(max).nullish().transform(value => value || null);
const date = z.preprocess(value => value === "" || value == null ? null : value, z.iso.date("Enter a valid warranty date.").nullable());
export const warrantySchema = z.object({
  provider: optional(160), start: date, end: date, reference: optional(160), notes: optional(1000),
}).refine(w => !w.start || !w.end || w.end >= w.start, { path: ["end"], message: "Warranty end cannot be before its start." });
export type Warranty = z.infer<typeof warrantySchema>;

export function parsePrice(source: Record<string, unknown>, issues: Issue[]) {
  if (source.unitCost == null || source.unitCost === "") return { unitCostMinor: null, currency: null };
  const amount = String(source.unitCost).trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount)) issues.push({ path: "unitCost", message: "Enter the price of one as a number, for example 45 or 45.90." });
  const [whole, cents = ""] = amount.split(".");
  const currency = typeof source.currency === "string" ? source.currency.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) issues.push({ path: "currency", message: "Give the currency as three letters, for example MYR." });
  return { unitCostMinor: Number(whole) * 100 + Number(cents.padEnd(2, "0")), currency };
}

const details = z.object({
  id: z.uuid(), expectedVersion: z.number().int(), warranty: warrantySchema.optional(),
  purchase: z.object({
    supplier: optional(160), orderReference: optional(160), invoiceNumber: optional(160),
    unitCost: z.union([z.string(), z.number()]).nullish(), currency: z.string().nullish(),
  }).optional(),
}).refine(value => value.warranty || value.purchase, "Enter purchase or warranty details.");

export function parseAcquisition(payload: unknown) {
  const parsed = details.safeParse(payload);
  if (!parsed.success) throw validation(fieldIssues(parsed.error));
  const { purchase, ...input } = parsed.data;
  const issues: Issue[] = [];
  const price = parsePrice(purchase ?? {}, issues);
  if (issues.length) throw validation(issues);
  return { ...input, purchase: purchase && { supplier: purchase.supplier, orderReference: purchase.orderReference, invoiceNumber: purchase.invoiceNumber, ...price } };
}

export const warrantyColumns = (w: Warranty) => sql`warranty_provider = ${w.provider}, warranty_start = ${w.start},
  warranty_end = ${w.end}, warranty_reference = ${w.reference}, warranty_notes = ${w.notes}`;

export async function runAcquisition(tx: Tx, actor: Actor, input: ReturnType<typeof parseAcquisition>) {
  const { id, expectedVersion, warranty, purchase } = input;
  const item = rows<{ version: number; lab_id: string; editable: boolean; linked: boolean }>(await tx.execute(sql`
    select version, lab_id, receipt_id is not null as linked,
      (archived_at is null and lifecycle = 'active' and tracking <> 'stock' and transit_order_id is null) as editable
    from items where id = ${id} for update`))[0];
  if (!item) throw notFound("The item no longer exists.");
  if (item.version !== expectedVersion) throw conflict("VERSION_CONFLICT", "The item changed. Reopen the form to review its details.");
  if (!item.editable) throw conflict("NOT_ACTIVE", "Choose an active tool or equipment record that is not in transit.");
  if (item.linked && purchase) throw conflict("RECEIPT_LINKED", "This item's purchase details come from its delivery.");
  const changes = [];
  if (purchase) changes.push(sql`purchase_supplier = ${purchase.supplier}, purchase_reference = ${purchase.orderReference},
    invoice_number = ${purchase.invoiceNumber}, unit_cost_minor = ${purchase.unitCostMinor}, currency = ${purchase.currency}`);
  if (warranty) changes.push(warrantyColumns(warranty));
  await tx.execute(sql`update items set ${sql.join(changes, sql`, `)} where id = ${id}`);
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.acquisition', 'item', ${id}, ${item.lab_id}, ${JSON.stringify({ purchase, warranty })}::jsonb)`);
  return { id };
}
