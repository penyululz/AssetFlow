import { sql } from "drizzle-orm";
import type { Principal } from "../principal";
import {can} from "../../domain/permissions";
import type { Actor } from "../auth";
import { rows, type Db } from "../db";
import { notFound } from "../errors";

export type Movement = {
  id: string;
  kind: "opening" | "receive" | "use" | "adjust" | "dispose" | "transfer_out" | "transfer_in";
  delta: number;
  balanceAfter: number;
  note: string | null;
  effectiveDate: string;
  actor: string;
  at: string;
};

/** A supply's stock movements, newest first. The item's balance is the sum of their deltas. */
export async function listMovements(db: Db, actor: Actor, itemId: string, principal?:Principal): Promise<Movement[]> {
  const item = rows<{ lab_id: string }>(await db.execute(sql`select lab_id from items where id = ${itemId}`))[0];
  const hosted=principal?.kind==="account";
  if (!item || (hosted && !can(principal.grants,"inventory.view",item.lab_id))) throw notFound("That item no longer exists.");
  const restricted=hosted && !can(principal.grants,"finance.view",item.lab_id);
  return rows<Movement>(
    await db.execute(sql`
      select m.id, m.kind, m.delta, m.balance_after as "balanceAfter",
        case when ${restricted} and m.note like 'Delivery on purchase request%' then 'Delivery on purchase request' else m.note end as note,
        to_char(m.effective_date, 'YYYY-MM-DD') as "effectiveDate", u.name as actor,
        to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
      from stock_movements m join users u on u.id = m.actor_id
      where m.item_id = ${itemId} order by m.created_at desc, m.id desc limit 200`),
  );
}