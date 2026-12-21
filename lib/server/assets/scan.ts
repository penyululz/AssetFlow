import { inScope, type LabScope } from "../sites/labs";
import { sql } from "drizzle-orm";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";

export type ScanMatch = {
  itemId: string;
  tag: string;
  name: string;
  labId: string;
  /** The scanned text, when it was a tag this item used to carry. */
  formerTag: string | null;
  via: "tag" | "asset_number";
};

/** What a handheld scanner sends is the code and then Enter, sometimes with a CR or Tab: trim all of that. */
export const normaliseCode = (raw: string): string => raw.trim();

type Found = { id: string; tag: string; name: string; lab_id: string };

/**
 * The one item a scanned code names: a current tag, then a former tag, then an asset number
 * (spaces and case ignored). Archived items are included. The single local workspace sees every site.
 */
export async function lookupCode(tx: Tx, _actor: Actor, raw: string, allowed: LabScope = "all"): Promise<ScanMatch | null> {
  const code = normaliseCode(raw);
  if (!code) return null;
  // An item at a site the request may not see is treated as not found.
  const visible = (row: Found | undefined) => (row && inScope(allowed, row.lab_id) ? row : undefined);
  const done = (row: Found | undefined, via: ScanMatch["via"], formerTag: string | null): ScanMatch | null =>
    row ? { itemId: row.id, tag: row.tag, name: row.name, labId: row.lab_id, formerTag, via } : null;

  const current = rows<Found>(
    await tx.execute(sql`
      select i.id, i.tag, n.name, i.lab_id from items i join item_names n on n.id = i.name_id
      where lower(i.tag) = lower(${code}) limit 1`),
  )[0];
  if (visible(current)) return done(current, "tag", null);

  const former = rows<Found>(
    await tx.execute(sql`
      select i.id, i.tag, n.name, i.lab_id from item_tags r join items i on i.id = r.item_id join item_names n on n.id = i.name_id
      where r.tag_lower = lower(${code}) limit 1`),
  )[0];
  if (visible(former)) return done(former, "tag", code);

  const number = rows<Found>(
    await tx.execute(sql`
      select i.id, i.tag, n.name, i.lab_id from items i join item_names n on n.id = i.name_id
      where i.asset_number is not null
        and lower(regexp_replace(i.asset_number, '\\s', '', 'g')) = lower(regexp_replace(${code}::text, '\\s', '', 'g'))
      order by (i.archived_at is not null), i.created_at desc limit 1`),
  )[0];
  return done(visible(number), "asset_number", null);
}
