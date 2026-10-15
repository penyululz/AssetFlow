import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";

export type RefOption = {
  id: string;
  field: string;
  /** Permanent key of a choice that came with the product; null for one an administrator added. */
  seedKey: string | null;
  label: string;
  description: string | null;
  parentId: string | null;
  sortOrder: number;
  /** Product types only: the middle part of new asset tags of this type (PC in L1-PC-001), or null for the kind letter. */
  tagPrefix: string | null;
  archived: boolean;
  version: number;
  /** How many records use this choice (items, for product types). */
  usage: number;
};

export type RefField = { key: string; label: string; description: string | null; selection: string | null; storedOn: string | null };

/** Which field a choice's parent must belong to. Fields not listed here have no parent. */
export const PARENT_FIELD: Record<string, string> = { product_category: "product_group", product_type: "product_category" };

const columns = sql`
  o.id, o.field, o.seed_key as "seedKey", o.label, o.description, o.parent_id as "parentId", o.sort_order as "sortOrder",
  o.tag_prefix as "tagPrefix", (o.archived_at is not null) as archived, o.version,
  (select count(*)::int from items i where i.product_type_id = o.id) as usage`;

export async function getOption(tx: Tx, id: string): Promise<RefOption | null> {
  return rows<RefOption>(await tx.execute(sql`select ${columns} from ref_options o where o.id = ${id}`))[0] ?? null;
}

/** Choices for forms and filters. Everyone signed in may read them; archived ones only on request. */
export async function listReference(db: Db, _actor: Actor, query: { field?: string; includeArchived?: boolean }): Promise<RefOption[]> {
  const filters: SQL[] = [sql`true`];
  if (query.field) filters.push(sql`o.field = ${query.field}`);
  if (!query.includeArchived) filters.push(sql`o.archived_at is null`);
  return rows<RefOption>(
    await db.execute(sql`
      select ${columns} from ref_options o join ref_fields f on f.key = o.field
      where ${sql.join(filters, sql` and `)} order by f.sort_order, o.sort_order, lower(o.label), o.id`),
  );
}

export async function listFields(db: Db): Promise<RefField[]> {
  return rows<RefField>(await db.execute(sql`select key, label, description, selection, stored_on as "storedOn" from ref_fields order by sort_order`));
}