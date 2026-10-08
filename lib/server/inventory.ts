import { sql, type SQL } from "drizzle-orm";
import type { Kind } from "@/lib/domain/tags";
import { visibleLabs } from "./access";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import { forbidden } from "./errors";

/** One inventory row as every screen and every write result shows it. */
export type ItemRow = {
  id: string;
  tag: string;
  name: string;
  labId: string;
  labCode: string;
  labName: string;
  kind: Kind;
  tracking: "individual" | "group" | "stock";
  quantity: number;
  stockUnit: string | null;
  model: string | null;
  location: string | null;
  serial: string | null;
  archived: boolean;
  version: number;
  createdAt: string;
  sortKey: string;
};

const itemColumns = sql`
  i.id, i.tag, n.name, i.lab_id as "labId", l.code as "labCode", l.name as "labName",
  i.kind, i.tracking, i.quantity, i.stock_unit as "stockUnit", i.model, i.location, i.serial,
  (i.archived_at is not null) as archived, i.version,
  to_char(i.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt",
  to_char(i.created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as "sortKey"
  from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id`;

export async function getItemRow(tx: Tx, id: string): Promise<ItemRow | null> {
  return rows<ItemRow>(await tx.execute(sql`select ${itemColumns} where i.id = ${id}`))[0] ?? null;
}

export type InventoryQuery = { labId?: string; q?: string; cursor?: string; limit?: number };
export type InventoryPage = { items: ItemRow[]; nextCursor: string | null; changeCursor: number };

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** One page of inventory, newest first, limited to labs the user may see. */
export async function listInventory(db: Db, actor: Actor, query: InventoryQuery): Promise<InventoryPage> {
  const labs = await visibleLabs(db, actor);
  const labIds = labs.map((lab) => lab.id);
  if (query.labId && !labIds.includes(query.labId)) {
    throw forbidden("You are not assigned to that lab.", "NOT_ASSIGNED");
  }
  const changeCursor = Number(rows<{ c: string }>(await db.execute(sql`select coalesce(max(id), 0) as c from changes`))[0]?.c ?? 0);
  const scope = query.labId ? [query.labId] : labIds;
  if (scope.length === 0) return { items: [], nextCursor: null, changeCursor };

  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const filters: SQL[] = [
    sql`i.archived_at is null`,
    sql`i.lab_id in (${sql.join(scope.map((id) => sql`${id}::uuid`), sql`, `)})`,
  ];
  const q = query.q?.trim();
  if (q) {
    const pattern = likePattern(q);
    filters.push(sql`(n.name ilike ${pattern} or i.tag ilike ${pattern} or i.serial ilike ${pattern}
      or i.model ilike ${pattern} or i.ip_address ilike ${pattern} or i.anydesk_id ilike ${pattern})`);
  }
  if (query.cursor) {
    const [sortKey, id] = Buffer.from(query.cursor, "base64url").toString("utf8").split("|");
    if (sortKey && id && /^[0-9a-f-]{36}$/i.test(id) && /^[\d\- :.]+$/.test(sortKey)) {
      filters.push(sql`(i.created_at, i.id) < ((${sortKey}::timestamp at time zone 'UTC'), ${id}::uuid)`);
    }
  }
  const found = rows<ItemRow>(
    await db.execute(sql`
      select ${itemColumns} where ${sql.join(filters, sql` and `)}
      order by i.created_at desc, i.id desc limit ${limit + 1}`),
  );
  const items = found.slice(0, limit);
  const last = items.at(-1);
  const nextCursor = found.length > limit && last ? Buffer.from(`${last.sortKey}|${last.id}`).toString("base64url") : null;
  return { items, nextCursor, changeCursor };
}

/** Active shared names matching what is being typed (case- and space-insensitive). */
export async function suggestNames(db: Db, typed: string): Promise<string[]> {
  const pattern = likePattern(typed.trim().replace(/\s+/g, " ").toLowerCase());
  const found = rows<{ name: string }>(
    await db.execute(sql`
      select name from item_names
      where archived_at is null and normalized like ${pattern}
      order by (normalized like ${pattern.slice(1)}) desc, name limit 12`),
  );
  return found.map((row) => row.name);
}
