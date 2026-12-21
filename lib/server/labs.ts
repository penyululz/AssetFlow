import { sql, type SQL } from "drizzle-orm";
import { rows, type Db, type Tx } from "./db";

export type LabRef = { id: string; code: string; name: string };

export type LabRow = {
  id: string;
  code: string;
  name: string;
  location: string | null;
  capacity: number | null;
  version: number;
  archived: boolean;
  itemCount: number;
};

/**
 * The sites a request may see (3.4 Stage 2): "all" for the standalone operator and workspace-wide grants, otherwise
 * the sites where the route's permission is held. Every list function takes one, defaulting to "all".
 */
export type LabScope = "all" | string[];

export const inScope = (scope: LabScope, labId: string | null | undefined): boolean => scope === "all" || (!!labId && scope.includes(labId));

/** A condition that `column` (a lab id) is in scope. */
export function labIn(column: SQL, scope: LabScope): SQL {
  if (scope === "all") return sql`true`;
  if (scope.length === 0) return sql`false`;
  return sql`${column} in (${sql.join(scope.map((id) => sql`${id}::uuid`), sql`, `)})`;
}

/** Every site in use, in number order, within the scope: the standalone operator sees and works in all of them. */
export async function activeLabs(tx: Tx, scope: LabScope = "all"): Promise<LabRef[]> {
  return rows<LabRef>(await tx.execute(sql`select id, code, name from labs where archived_at is null and ${labIn(sql`id`, scope)} order by number`));
}

/** Every site with its item count, archived ones last. */
export async function listLabs(db: Db, scope: LabScope = "all"): Promise<LabRow[]> {
  const found = rows<Omit<LabRow, "itemCount"> & { itemCount: string }>(
    await db.execute(sql`
      select l.id, l.code, l.name, l.location, l.capacity, l.version, l.archived_at is not null as archived,
        (select count(*) from items i where i.lab_id = l.id and i.archived_at is null and i.lifecycle = 'active') as "itemCount"
      from labs l where ${labIn(sql`l.id`, scope)} order by l.archived_at is not null, l.number`),
  );
  return found.map((lab) => ({ ...lab, itemCount: Number(lab.itemCount) }));
}
