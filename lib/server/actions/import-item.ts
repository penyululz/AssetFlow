/**
 * import.ensureItem: the one step by which an import finds, or makes, the record for a workbook item.
 *
 * Looking for the record and making it happen in one transaction, behind a guard on (lab, item name). Two
 * imports of the same workbook running at the same moment therefore cannot both find nothing and both make
 * a record: the second waits, then finds the first one's.
 */
import { sql } from "drizzle-orm";
import { normalizeName } from "@/lib/domain/names";
import { requireAdministrator } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { validation } from "../errors";
import { parseItemCreate, runItemCreate, type ItemCreateInput } from "./item-create";

export type EnsureItemInput = { labId: string; name: string; create: ItemCreateInput | null };
export type EnsureItemResult = { itemId: string | null; created: boolean; matches: number };

export function parseEnsureItem(payload: unknown): EnsureItemInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (typeof source.labId !== "string" || !/^[0-9a-f-]{36}$/i.test(source.labId) || typeof source.name !== "string" || !source.name.trim()) {
    throw validation([{ path: "name", message: "The import step is incomplete." }]);
  }
  // What to make if nothing is found. Null means: only look.
  const create = source.create ? parseItemCreate({ ...(source.create as Record<string, unknown>), labId: source.labId, name: source.name }) : null;
  return { labId: source.labId, name: source.name.trim(), create };
}

export async function runEnsureItem(tx: Tx, actor: Actor, input: EnsureItemInput): Promise<EnsureItemResult> {
  requireAdministrator(actor, "import a workbook");
  // The same form item names are stored under for comparison: lower case, trimmed, inner spaces collapsed.
  const name = normalizeName(input.name);
  // Before the lookup, and held to the end of the transaction.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(${input.labId}::uuid, ${name}::text)::text, 0))`);
  const found = rows<{ id: string }>(
    await tx.execute(sql`
      select i.id from items i join item_names n on n.id = i.name_id
      where i.lab_id = ${input.labId} and n.normalized = ${name} and i.archived_at is null and i.kind <> 'supply'`),
  );
  if (found.length === 1) return { itemId: found[0]!.id, created: false, matches: 1 };
  if (found.length > 1 || !input.create) return { itemId: null, created: false, matches: found.length };
  const made = await runItemCreate(tx, actor, input.create);
  return { itemId: made.item.id, created: true, matches: 0 };
}
