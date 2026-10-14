/**
 * Transaction-wide guards for the two tree structures (items fitted in items, places inside places).
 *
 * A row lock on the rows being edited is not enough for a tree: two people editing different rows can each
 * pass a "no loop" check and together make a loop, and a part can be taken out of equipment at the moment
 * that equipment is handed out. So every write that changes one of these trees, or that depends on its
 * shape (handing out, sending, receiving or moving an item with parts; putting an item in a place), first
 * takes the tree's guard. It is held until the transaction ends. It is always taken BEFORE any row lock.
 */
import { sql } from "drizzle-orm";
import { rows, type Tx } from "./db";
import { conflict } from "./errors";

/** One writer at a time on what is fitted in what, and on anything that moves or hands out equipment. */
export const partsGuard = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(81421, 1)`);
/** One writer at a time on places and on where items are kept. */
export const placesGuard = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(81421, 2)`);

export type ChainMember = { id: string; tag: string; in_transit: boolean; checked_out: number };

/**
 * An item and everything it is fitted in, up to the outermost equipment, locked. Call under the parts guard.
 * `union` (not `union all`) so that a loop left by an earlier fault ends the walk instead of running for ever.
 */
export async function lockChain(tx: Tx, itemId: string): Promise<ChainMember[]> {
  return rows<ChainMember>(
    await tx.execute(sql`
      with recursive up as (
        select id, parent_id from items where id = ${itemId}
        union select i.id, i.parent_id from items i join up on i.id = up.parent_id)
      select i.id, i.tag, i.transit_order_id is not null as in_transit,
        (select count(*)::int from checkouts c where c.item_id = i.id and c.status = 'active') as checked_out
      from items i where i.id in (select id from up) order by i.id for update of i`),
  );
}

/** Refuses fitting or removing a part while the equipment it is (or would be) part of is away. */
export function requireChainAtHome(chain: ChainMember[], exceptId?: string) {
  for (const member of chain) {
    if (member.id === exceptId) continue;
    if (member.in_transit) throw conflict("IN_TRANSIT", `${member.tag} is on a transfer that has not been received yet. Parts cannot be fitted or taken out until it arrives.`);
    if (member.checked_out > 0) throw conflict("CHECKED_OUT", `${member.tag} is checked out. Record its return before fitting or taking out parts.`);
  }
}

/** An item and everything fitted in it, at any depth. Call under the parts guard. */
export async function subtreeIds(tx: Tx, itemId: string): Promise<string[]> {
  return rows<{ id: string }>(
    await tx.execute(sql`
      with recursive down as (
        select id from items where id = ${itemId}
        union select i.id from items i join down on i.parent_id = down.id)
      select id from down`),
  ).map((entry) => entry.id);
}

/**
 * A licence seat is for equipment of the licence's own lab. Equipment that holds an installed seat, or has a
 * part that does, cannot change lab until the seat is released. Call under the parts guard with the item locked.
 */
export async function requireNoSeats(tx: Tx, itemId: string) {
  const held = rows<{ tag: string; licence: string }>(
    await tx.execute(sql`
      select i.tag, c.name as licence from licence_seats s join items i on i.id = s.item_id join licences c on c.id = s.licence_id
      where s.item_id in (${sql.join((await subtreeIds(tx, itemId)).map((id) => sql`${id}::uuid`), sql`, `)}) and s.released_at is null limit 1`),
  )[0];
  if (held) throw conflict("LICENCE_SEATS_IN_USE", `${held.tag} has a seat of ${held.licence} installed, and a seat stays with its site. Release the seat before it changes site.`);
}
