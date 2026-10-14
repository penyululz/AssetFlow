import { sql } from "drizzle-orm";
import { seesAllSites } from "./access";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";

export type LabRow = {
  id: string;
  code: string;
  name: string;
  location: string | null;
  capacity: number | null;
  version: number;
  archived: boolean;
  itemCount: number;
  technicians: string[];
};

/** Labs with their counts. Technicians see assigned labs; administrators also see archived ones. */
export async function listLabs(db: Db, actor: Actor): Promise<LabRow[]> {
  const scope =
    !seesAllSites(actor)
      ? sql`where l.archived_at is null and l.id in (select lab_id from lab_assignments where user_id = ${actor.id})`
      : actor.role === "administrator"
        ? sql``
        : sql`where l.archived_at is null`;
  const found = rows<Omit<LabRow, "itemCount"> & { itemCount: string }>(
    await db.execute(sql`
      select l.id, l.code, l.name, l.location, l.capacity, l.version, l.archived_at is not null as archived,
        (select count(*) from items i where i.lab_id = l.id and i.archived_at is null and i.lifecycle = 'active') as "itemCount",
        coalesce((select array_agg(u.name order by u.name) from lab_assignments a join users u on u.id = a.user_id
                  where a.lab_id = l.id and u.active and u.role = 'technician'), '{}') as technicians
      from labs l ${scope} order by l.archived_at is not null, l.number`),
  );
  return found.map((lab) => ({ ...lab, itemCount: Number(lab.itemCount) }));
}
