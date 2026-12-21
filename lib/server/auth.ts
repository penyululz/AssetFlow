import { sql } from "drizzle-orm";
import { rows, type Tx } from "./db";

/**
 * Who a change is recorded against. AssetFlow has one operator, the local workspace; other rows in
 * `users` are former staff accounts kept only so the records they made still show their names.
 */
export type Actor = { id: string; name: string };

export async function loadActor(db: Tx, userId: string): Promise<Actor | null> {
  return rows<Actor>(await db.execute(sql`select id, name from users where id = ${userId} and active`))[0] ?? null;
}
