/**
 * import.ensureItem: the one step by which an import finds, or makes, the record for a workbook item.
 *
 * Looking for the record and making it happen in one transaction, behind a guard on (lab, item name). Two
 * imports of the same workbook running at the same moment therefore cannot both find nothing and both make
 * a record: the second waits, then finds the first one's.
 */
import { sql } from "drizzle-orm";
import { normalizeName } from "@/lib/domain/names";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { validation } from "../errors";
import { personForImport } from "../sites/people";
import { parseItemCreate, runItemCreate, type ItemCreateInput } from "./item-create";

/** `tag`: the asset ID to look the record up by when nothing is to be made (`create` carries its own). `personName`: the person in charge a new record is given; found or made only when a record is made. */
export type EnsureItemInput = { labId: string; name: string; create: ItemCreateInput | null; tag?: string; personName?: string };
export type EnsureItemResult = { itemId: string | null; created: boolean; matches: number; conflict?: string; personCreated?: string };

export function parseEnsureItem(payload: unknown): EnsureItemInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (typeof source.labId !== "string" || !/^[0-9a-f-]{36}$/i.test(source.labId) || typeof source.name !== "string" || !source.name.trim()) {
    throw validation([{ path: "name", message: "The import step is incomplete." }]);
  }
  // What to make if nothing is found. Null means: only look.
  const create = source.create ? parseItemCreate({ ...(source.create as Record<string, unknown>), labId: source.labId, name: source.name }) : null;
  const tag = typeof source.tag === "string" && source.tag.trim() ? source.tag.trim().slice(0, 40) : undefined;
  const personName = typeof source.personName === "string" && source.personName.trim() ? source.personName.trim() : undefined;
  return { labId: source.labId, name: source.name.trim(), create, tag, personName };
}

export async function runEnsureItem(tx: Tx, actor: Actor, input: EnsureItemInput): Promise<EnsureItemResult> {
  // The same form item names are stored under for comparison: lower case, trimmed, inner spaces collapsed.
  const name = normalizeName(input.name);
  // Before the lookup, and held to the end of the transaction.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(${input.labId}::uuid, ${name}::text)::text, 0))`);
  const found = rows<{ id: string }>(
    await tx.execute(sql`
      select i.id from items i join item_names n on n.id = i.name_id
      where i.lab_id = ${input.labId} and n.normalized = ${name} and i.archived_at is null and i.kind <> 'supply'`),
  );
  // A row that gives an asset ID means one particular record. The ID is looked for first, wherever it is: an ID
  // belongs to one record for good, so one that is in use for something else is said, never reused or guessed past.
  const tag = input.create?.tag ?? input.tag;
  if (tag) {
    const owner = rows<{ id: string; lab_id: string; normalized: string; name: string; lab: string; archived: boolean; kind: string }>(
      await tx.execute(sql`
        select i.id, i.lab_id, n.normalized, n.name, l.name as lab, i.archived_at is not null as archived, i.kind
        from item_tags r join items i on i.id = r.item_id join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
        where r.tag_lower = lower(${tag})`),
    )[0];
    if (owner) {
      if (owner.kind === "supply") return { itemId: null, created: false, matches: 0, conflict: `Asset ID ${tag} belongs to ${owner.name}, which is kept as a supply. Supplies are not part of a weekly check.` };
      if (owner.lab_id === input.labId && owner.normalized === name && !owner.archived) return { itemId: owner.id, created: false, matches: 1 };
      return { itemId: null, created: false, matches: 0, conflict: `Asset ID ${tag} already belongs to ${owner.name} in ${owner.lab}${owner.archived ? " (archived)" : ""}.` };
    }
    if (!input.create) return { itemId: null, created: false, matches: 0 };
    const { create, personCreated } = await withPerson(tx, actor, input.create, input.personName);
    const made = await runItemCreate(tx, actor, create);
    return { itemId: made.item.id, created: true, matches: 0, ...(personCreated ? { personCreated } : {}) };
  }
  if (found.length === 1) return { itemId: found[0]!.id, created: false, matches: 1 };
  if (found.length > 1 || !input.create) return { itemId: null, created: false, matches: found.length };
  const { create, personCreated } = await withPerson(tx, actor, input.create, input.personName);
  const made = await runItemCreate(tx, actor, create);
  return { itemId: made.item.id, created: true, matches: 0, ...(personCreated ? { personCreated } : {}) };
}

/** The record to make, with its person in charge found or made. Done here so nobody is made for a record that already exists. */
async function withPerson(tx: Tx, actor: Actor, create: ItemCreateInput, personName?: string): Promise<{ create: ItemCreateInput; personCreated?: string }> {
  if (!personName) return { create };
  const person = await personForImport(tx, actor, personName);
  return { create: { ...create, personId: person.id }, ...(person.created ? { personCreated: personName } : {}) };
}
