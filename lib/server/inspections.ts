import { sql } from "drizzle-orm";
import { isDate, isFriday, weekLabel } from "@/lib/domain/weeks";
import type { Kind } from "@/lib/domain/tags";
import type { LabRef } from "./access";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";
import { notFound, validation } from "./errors";
import { requireLabRead } from "./inventory";

export const PRESENCES = ["present", "missing", "loaned", "under_repair"] as const;
export const CONDITIONS = ["working", "needs_repair", "not_working", "incomplete", "not_tested"] as const;
export type Presence = (typeof PRESENCES)[number];
export type Condition = (typeof CONDITIONS)[number];

export type ObservedGroup = { id: string; quantity: number; presence: Presence; condition: Condition; note: string | null };

export type WeekRow = {
  item: { id: string; tag: string; name: string; kind: Kind; tracking: "individual" | "group"; quantity: number; model: string | null; location: string | null };
  /** What was actually checked this week. Null until someone checks or confirms it. */
  current: { groups: ObservedGroup[]; checkedAt: string; checkedBy: string; carried: boolean } | null;
  /** The most recent earlier result, shown for reference. It does not count as checked this week. */
  previous: { weekEnding: string; checkedAt: string; groups: ObservedGroup[]; canConfirm: boolean } | null;
  uncheckedQuantity: number;
  /** Units recorded this week beyond what the record now holds. Above zero only if the record shrank after it was checked. */
  overQuantity: number;
  /** How many times this item's result has been recorded this week. Sent back with a change, so a stale screen cannot overwrite a newer result. */
  revision: number;
  /** Set when the item was checked this week but is no longer in this lab's inspection list, saying why. */
  departed: string | null;
};

export type WeekView = {
  lab: LabRef;
  weekEnding: string;
  ref: string;
  inspection: { id: string; status: "draft" | "submitted" | "returned" | "approved"; version: number } | null;
  rows: WeekRow[];
  progress: { items: number; itemsChecked: number; units: number; checkedUnits: number; withIssues: number };
  /** Units by condition and by presence, from this week's checks only. */
  totals: { working: number; needsRepair: number; notWorking: number; incomplete: number; notTested: number; present: number; missing: number; loaned: number; underRepair: number };
};

type ObservationRow = ObservedGroup & { itemId: string; checkedAt: string; checkedBy: string; carried: boolean; weekEnding: string };

const observationColumns = sql`
  o.id, o.item_id as "itemId", o.quantity, o.presence, o.condition, o.note, u.name as "checkedBy", (o.carried_from is not null) as carried,
  to_char(o.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "checkedAt", to_char(ins.week_ending, 'YYYY-MM-DD') as "weekEnding"
  from observations o join inspections ins on ins.id = o.inspection_id join users u on u.id = o.checked_by`;

const group = ({ id, quantity, presence, condition, note }: ObservationRow): ObservedGroup => ({ id, quantity, presence, condition, note });

/** A lab's inspection for one week: every inspectable item with this week's check, or last time's result for reference. */
export async function getWeek(db: Db, actor: Actor, labId: string, weekEnding: string): Promise<WeekView> {
  if (!isDate(weekEnding) || !isFriday(weekEnding)) throw validation([{ path: "weekEnding", message: "Reporting weeks end on a Friday." }]);
  const lab = rows<LabRef>(await db.execute(sql`select id, code, name from labs where id = ${labId}`))[0];
  if (!lab) throw notFound("That lab no longer exists.");
  await requireLabRead(db, actor, labId);

  const inspection = rows<NonNullable<WeekView["inspection"]>>(
    await db.execute(sql`select id, status, version from inspections where lab_id = ${labId} and week_ending = ${weekEnding}`),
  )[0] ?? null;
  const items = rows<WeekRow["item"]>(
    await db.execute(sql`
      select i.id, i.tag, n.name, i.kind, i.tracking, i.quantity, i.model, i.location
      from items i join item_names n on n.id = i.name_id
      where i.lab_id = ${labId} and i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply'
      order by regexp_replace(lower(i.tag), '[0-9]+$', ''), coalesce(nullif(substring(i.tag from '[0-9]+$'), ''), '0')::numeric, i.id`),
  );
  // Items checked this week that have since left the list (moved, archived, retired). They stay visible.
  const departed = inspection
    ? rows<WeekRow["item"] & { reason: string }>(
        await db.execute(sql`
          select i.id, i.tag, n.name, i.kind, i.tracking, i.quantity, i.model, i.location,
            case when i.lab_id <> ${labId} then 'has moved to another lab' when i.archived_at is not null then 'has been archived'
                 when i.lifecycle <> 'active' then 'has been marked ' || i.lifecycle else 'has left the inspection list' end as reason
          from items i join item_names n on n.id = i.name_id
          where i.id in (select item_id from observations where inspection_id = ${inspection.id} and superseded_at is null)
            and not (i.lab_id = ${labId} and i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply')
          order by i.tag`),
      )
    : [];
  const revisions = new Map(
    inspection
      ? rows<{ itemId: string; revision: number }>(
          await db.execute(sql`select item_id as "itemId", count(*)::int as revision from observations where inspection_id = ${inspection.id} group by item_id`),
        ).map((entry) => [entry.itemId, entry.revision])
      : [],
  );
  const current = inspection
    ? rows<ObservationRow>(await db.execute(sql`select ${observationColumns} where o.inspection_id = ${inspection.id} and o.superseded_at is null order by o.created_at, (o.presence <> 'present'), (o.condition <> 'working'), o.quantity desc, o.id`))
    : [];
  // For each item, the entries of the most recent earlier week in which it was actually recorded.
  const previous = rows<ObservationRow>(
    await db.execute(sql`
      select ${observationColumns}
      where o.superseded_at is null and ins.week_ending < ${weekEnding}
        and o.item_id in (select id from items where lab_id = ${labId})
        and ins.week_ending = (
          select max(i2.week_ending) from observations o2 join inspections i2 on i2.id = o2.inspection_id
          where o2.item_id = o.item_id and o2.superseded_at is null and i2.week_ending < ${weekEnding})
      order by o.created_at, (o.presence <> 'present'), (o.condition <> 'working'), o.quantity desc, o.id`),
  );

  const totals: WeekView["totals"] = { working: 0, needsRepair: 0, notWorking: 0, incomplete: 0, notTested: 0, present: 0, missing: 0, loaned: 0, underRepair: 0 };
  const conditionKey = { working: "working", needs_repair: "needsRepair", not_working: "notWorking", incomplete: "incomplete", not_tested: "notTested" } as const;
  const presenceKey = { present: "present", missing: "missing", loaned: "loaned", under_repair: "underRepair" } as const;
  const latest = (list: ObservationRow[]) => list.reduce((max, entry) => (entry.checkedAt > max ? entry.checkedAt : max), "");

  let checkedUnits = 0;
  let itemsChecked = 0;
  let withIssues = 0;
  const result: WeekRow[] = items.map((item) => {
    const now = current.filter((entry) => entry.itemId === item.id);
    const before = previous.filter((entry) => entry.itemId === item.id);
    const recorded = now.reduce((sum, entry) => sum + entry.quantity, 0);
    // Coverage never exceeds the record; anything recorded beyond it is reported separately and blocks submission.
    const seen = Math.min(item.quantity, recorded);
    checkedUnits += seen;
    if (now.length && seen === item.quantity) itemsChecked++;
    if (now.some((entry) => entry.condition !== "working" || entry.presence !== "present")) withIssues++;
    for (const entry of now) {
      totals[conditionKey[entry.condition]] += entry.quantity;
      totals[presenceKey[entry.presence]] += entry.quantity;
    }
    return {
      item,
      current: now.length ? { groups: now.map(group), checkedAt: latest(now), checkedBy: now.at(-1)!.checkedBy, carried: now.every((entry) => entry.carried) } : null,
      previous: before.length
        ? {
            weekEnding: before[0]!.weekEnding,
            checkedAt: latest(before),
            groups: before.map(group),
            // Only a complete earlier result can be confirmed: its groups must still account for every unit.
            canConfirm: before.reduce((sum, entry) => sum + entry.quantity, 0) === item.quantity,
          }
        : null,
      uncheckedQuantity: item.quantity - seen,
      overQuantity: Math.max(0, recorded - item.quantity),
      revision: revisions.get(item.id) ?? 0,
      departed: null,
    };
  });
  for (const { reason, ...item } of departed) {
    const now = current.filter((entry) => entry.itemId === item.id);
    result.push({
      item: { ...item, quantity: now.reduce((sum, entry) => sum + entry.quantity, 0) },
      current: { groups: now.map(group), checkedAt: latest(now), checkedBy: now.at(-1)!.checkedBy, carried: now.every((entry) => entry.carried) },
      previous: null,
      uncheckedQuantity: 0,
      overQuantity: 0,
      revision: revisions.get(item.id) ?? 0,
      departed: reason,
    });
  }

  return {
    lab,
    weekEnding,
    ref: weekLabel(lab.code, weekEnding),
    inspection,
    rows: result,
    progress: { items: items.length, itemsChecked, units: items.reduce((sum, item) => sum + item.quantity, 0), checkedUnits, withIssues },
    totals,
  };
}