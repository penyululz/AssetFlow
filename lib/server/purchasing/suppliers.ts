import { sql } from "drizzle-orm";
import { z } from "zod";
import { normalizeName, tidyName } from "@/lib/domain/names";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation } from "../errors";
import { fieldIssues } from "../actions/item-create";

const optional = (max: number) => z.string().trim().max(max).nullish().transform(value => value || null);
const fields = z.object({
  labId:z.uuid().optional(),
  name: z.string().transform(tidyName).pipe(z.string().min(1, "Enter a supplier name.").max(160)),
  contact: optional(160), phone: optional(60), email: optional(254), address: optional(500), notes: optional(1000),
});
const schema = z.union([
  fields.extend({ id: z.undefined().optional(), active: z.undefined().optional() }),
  fields.extend({ id: z.uuid(), expectedVersion: z.number().int(), active: z.boolean() }),
]);
type Input = z.infer<typeof schema>;
export type Supplier = z.infer<typeof fields> & { id: string; version: number; active: boolean };
const columns = sql`id, name, contact, phone, email, address, notes, active, version`;

export async function listSuppliers(tx: Tx) {
  return rows<Supplier>(await tx.execute(sql`select ${columns} from suppliers order by normalized`));
}

export function parseSupplier(payload: unknown): Input {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const details = fields.safeParse(payload);
    throw validation(details.success ? [{ path: "id", message: "Reload the supplier and try again." }] : fieldIssues(details.error));
  }
  return parsed.data;
}

export async function runSupplier(tx: Tx, actor: Actor, input: Input) {
  const { name, contact, phone, email, address, notes } = input;
  const normalized = normalizeName(name);
  const duplicate = rows<{ active: boolean }>(await tx.execute(sql`
    select active from suppliers where normalized = ${normalized} and id is distinct from ${input.id ?? null}::uuid`))[0];
  if (duplicate) throw validation([{ path: "name", message: duplicate.active ? "This supplier already exists." : "This supplier is inactive. Make it active again." }]);
  const supplier = rows<Supplier>(await tx.execute(input.id !== undefined ? sql`
    update suppliers set name = ${name}, normalized = ${normalized}, contact = ${contact}, phone = ${phone}, email = ${email},
      address = ${address}, notes = ${notes}, active = ${input.active}
    where id = ${input.id} and version = ${input.expectedVersion} returning ${columns}` : sql`
    insert into suppliers (name, normalized, contact, phone, email, address, notes)
    values (${name}, ${normalized}, ${contact}, ${phone}, ${email}, ${address}, ${notes}) returning ${columns}`))[0];
  if (!supplier) throw conflict("VERSION_CONFLICT", "This supplier has changed. Reopen it to see the latest details.");
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail)
    values (${actor.id}, ${input.id ? "supplier.update" : "supplier.create"}, 'supplier', ${supplier.id}, ${JSON.stringify({ name, active: supplier.active })}::jsonb)`);
  return { supplier };
}

export async function supplierName(tx: Tx, id: string) {
  const supplier = rows<{ name: string; active: boolean }>(await tx.execute(sql`select name, active from suppliers where id = ${id} for share`))[0];
  if (!supplier) throw notFound("That supplier no longer exists.");
  if (!supplier.active) throw validation([{ path: "supplierId", message: "Choose an active supplier." }]);
  return supplier.name;
}
