import { sql } from "drizzle-orm";
import { labIn, type LabScope } from "./sites/labs";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";

export type Change = { id: number; entity: string; entityId: string; labId: string | null };
export type ChangePage = { cursor: number; changes: Change[]; reload: boolean };

const MAX_CHANGES = 200;

/**
 * The poll behind "is there anything new?". Returns only IDs of what changed
 * since the cursor, never records, so its size does not grow with the database.
 * When the caller is too far behind it is told to reload the screen it is on.
 */
export async function changesSince(db: Db, actor: Actor, since: number, allowed: LabScope = "all"): Promise<ChangePage> {
  const from = Number.isSafeInteger(since) && since > 0 ? since : 0;
  const latest = Number(rows<{ c: string }>(await db.execute(sql`select coalesce(max(id), 0) as c from changes`))[0]?.c ?? 0);
  if (latest <= from) return { cursor: Math.max(from, latest), changes: [], reload: false };

  const found = rows<{ id: string; entity: string; entityId: string; labId: string | null }>(
    await db.execute(sql`
      select id, entity, entity_id as "entityId", lab_id as "labId" from changes
      where id > ${from} and id <= ${latest} and (lab_id is null or ${labIn(sql`lab_id`, allowed)}) order by id limit ${MAX_CHANGES + 1}`),
  );
  if (found.length > MAX_CHANGES) return { cursor: latest, changes: [], reload: true };
  return { cursor: latest, changes: found.map((row) => ({ ...row, id: Number(row.id) })), reload: false };
}
