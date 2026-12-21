import { sql } from "drizzle-orm";
import type { Actor } from "../auth";
import type { Tx } from "../db";
import { AppError, validation, type Issue } from "../errors";
import type { ItemRow } from "../assets/inventory";
import { assetNumberHolder, assetNumberTaken, parseItemCreate, runItemCreate, tagOwner, type ItemCreateInput } from "./item-create";

const ROW_FIELDS = ["tag", "serial", "ipAddress", "anydeskId", "location", "notes", "assetNumber"] as const;

/** Rows that failed their own checks are null; their problems are in `issues` and reported together with tag clashes. */
export type BatchInput = { labId: string; rows: (ItemCreateInput | null)[]; issues: Issue[] };

/** Shared details plus 2 to 100 rows of per-unit identifiers. Every row is checked before anything is written. */
export function parseBatchCreate(payload: unknown): BatchInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const list = source.rows;
  if (source.kind === "supply") {
    throw validation([{ path: "kind", message: "Supplies are one stock record with a quantity. Use Add item for them." }]);
  }
  if (!Array.isArray(list) || list.length < 2 || list.length > 100) {
    throw validation([{ path: "rows", message: "Add between 2 and 100 assets at a time." }]);
  }
  const { rows: _rows, ...shared } = source;
  const issues: Issue[] = [];
  const parsed: (ItemCreateInput | null)[] = [];
  const seenTags = new Map<string, number>();
  const seenNumbers = new Set<string>();
  list.forEach((entry, index) => {
    const row = (entry ?? {}) as Record<string, unknown>;
    const overrides = Object.fromEntries(ROW_FIELDS.filter((key) => typeof row[key] === "string" && (row[key] as string).trim()).map((key) => [key, row[key]]));
    try {
      const input = parseItemCreate({ ...shared, tag: undefined, assetNumber: undefined, serial: undefined, ipAddress: undefined, anydeskId: undefined, ...overrides, tracking: "individual", quantity: undefined });
      parsed.push(input);
      if (input.tag) {
        const key = input.tag.toLowerCase();
        if (seenTags.has(key)) issues.push({ path: "tag", message: `Tag ${input.tag} is used twice in this batch.`, row: index });
        else seenTags.set(key, index);
      }
      if (input.assetNumber) {
        const key = input.assetNumber.toLowerCase().replace(/\s+/g, "");
        if (seenNumbers.has(key)) issues.push({ path: "assetNumber", message: `Asset number ${input.assetNumber} is used twice in this batch.`, row: index });
        else seenNumbers.add(key);
      }
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      parsed.push(null);
      // A problem in the shared details is reported once, not once per row.
      for (const issue of error.issues) {
        const perRow = (ROW_FIELDS as readonly string[]).includes(issue.path);
        if (perRow) issues.push({ ...issue, row: index });
        else if (!issues.some((known) => known.path === issue.path && known.row === undefined)) issues.push(issue);
      }
    }
  });
  const sharedIssues = issues.filter((issue) => issue.row === undefined);
  if (sharedIssues.length) throw validation(sharedIssues);
  return { labId: String(source.labId), rows: parsed, issues };
}

export async function runBatchCreate(tx: Tx, actor: Actor, input: BatchInput): Promise<{ items: ItemRow[] }> {
  // Tags already in use are found for every row before the first insert, so the answer lists them all.
  const issues: Issue[] = [...input.issues];
  for (const [index, row] of input.rows.entries()) {
    if (!row?.tag) continue;
    const owner = await tagOwner(tx, row.tag);
    if (owner) issues.push({ path: "tag", message: `Tag ${row.tag} is already used by ${owner.name} in ${owner.lab}.`, row: index });
  }
  for (const [index, row] of input.rows.entries()) {
    if (!row?.assetNumber) continue;
    const holder = await assetNumberHolder(tx, row.assetNumber);
    if (holder) issues.push(assetNumberTaken(row.assetNumber, holder, index));
  }
  if (issues.length) throw validation(issues);

  const items: ItemRow[] = [];
  const ready = input.rows as ItemCreateInput[];
  for (const [index, row] of ready.entries()) {
    try {
      items.push((await runItemCreate(tx, actor, row)).item);
    } catch (error) {
      if (error instanceof AppError && error.issues.length) {
        throw new AppError(error.status, error.code, error.message, error.issues.map((issue) => ({ ...issue, row: index })));
      }
      throw error; // the transaction rolls back: all rows or none
    }
  }
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.batchCreate', 'lab', ${input.labId}, ${input.labId}, ${JSON.stringify({ count: items.length, name: ready[0]!.name })}::jsonb)`);
  return { items };
}
