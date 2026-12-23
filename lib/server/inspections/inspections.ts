import { timeZone } from "@/lib/domain/zone";
import { sql, type SQL } from "drizzle-orm";
import { isDate, isFriday, weekLabel } from "@/lib/domain/weeks";
import type { Kind } from "@/lib/domain/tags";
import type { LabRef } from "../sites/labs";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { notFound, validation } from "../errors";
import { placePath } from "../query-helpers";

import { CONDITIONS, PRESENCES, type Condition, type Presence } from "@/lib/domain/condition";

// The values live in the domain module so pure rules can use them; they are re-exported for existing imports.
export { CONDITIONS, PRESENCES };
export type { Condition, Presence };

export type ObservedGroup = { id: string; quantity: number; presence: Presence; condition: Condition; note: string | null };

export type WeekRow = {
  /** The item as it stood on the report date: `quantity`, `kind` and `tracking` are the values it had then. */
  item: { id: string; tag: string; name: string; kind: Kind; tracking: "individual" | "group"; quantity: number; model: string | null; location: string | null;
    /** Where it is kept now. Absent in reports stored earlier. */
    placePath?: string | null; wholeSite?: boolean };
  /**
   * What was actually checked this week. Null until someone checks or confirms it. `carried` is set when the result
   * was copied from an earlier week; `autoCarried` when that happened without anyone looking, because the week
   * was submitted with the item untouched (the date and person are then those of the check it came from).
   * `autoCarried` is absent in reports stored earlier.
   */
  current: { groups: ObservedGroup[]; checkedAt: string; checkedBy: string; carried: boolean; autoCarried?: boolean } | null;
  /**
   * The most recent earlier result, shown for reference. It does not count as checked this week.
   * The group ids identify exactly what was shown, and are sent back when it is confirmed as unchanged.
   * `canConfirm` is true only for a result that accounts for every unit, that no assessment is newer than
   * (`newerAssessment`), and whose On loan units are the number checked out now (`loanChanged`).
   * `complete` says whether it accounts for every unit: such a result is carried over if nobody checks the item.
   * The last three are absent in reports stored earlier.
   */
  previous: {
    weekEnding: string;
    checkedAt: string;
    checkedBy: string;
    groups: ObservedGroup[];
    canConfirm: boolean;
    complete?: boolean;
    newerAssessment?: { ref: string; at: string } | null;
    loanChanged?: boolean;
  } | null;
  uncheckedQuantity: number;
  /** Units recorded this week beyond what the record held on the report date. */
  overQuantity: number;
  /** Units of this item that are checked out now. The weekly check starts from it and warns when a result disagrees. */
  checkedOut: number;
  /** How many times this item's result has been recorded this week. Sent back with a change, so a stale screen cannot overwrite a newer result. */
  revision: number;
  /** Set when the item was checked this week but was not on this lab's list on the report date, saying why. It is listed but not counted. */
  departed: string | null;
  /** Set when the item is on this week's list but has changed since the report date (moved, archived, retired, recounted). It still counts for this week. Absent in reports stored earlier. */
  since?: string | null;
  /** True when the item's lab and quantity on the report date are assumed, because the date is before its history was kept. Absent in reports stored earlier. */
  assumed?: boolean;
};

export type WeekView = {
  lab: LabRef;
  weekEnding: string;
  ref: string;
  inspection: { id: string; status: "draft" | "submitted" | "returned" | "approved"; version: number } | null;
  /**
   * The moment the list of equipment is taken at: the end of the week-ending Friday (Malaysia time), or
   * now while that Friday has not ended yet. What a lab had to check in a week does not change afterwards.
   * Absent in reports stored earlier.
   */
  rosterAt?: string;
  rows: WeekRow[];
  progress: { items: number; itemsChecked: number; units: number; checkedUnits: number; withIssues: number };
  /** Units by condition and by presence, from this week's checks only. */
  totals: { working: number; needsRepair: number; notWorking: number; incomplete: number; notTested: number; present: number; missing: number; loaned: number; underRepair: number };
};

type ObservationRow = ObservedGroup & { itemId: string; checkedAt: string; checkedBy: string; carried: boolean; autoCarried: boolean; weekEnding: string };

const observationColumns = sql`
  o.id, o.item_id as "itemId", o.quantity, o.presence, o.condition, o.note, u.name as "checkedBy", (o.carried_from is not null) as carried, o.auto_carried as "autoCarried",
  to_char(o.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "checkedAt", to_char(ins.week_ending, 'YYYY-MM-DD') as "weekEnding"
  from observations o join inspections ins on ins.id = o.inspection_id join users u on u.id = o.checked_by`;

const group = ({ id, quantity, presence, condition, note }: ObservationRow): ObservedGroup => ({ id, quantity, presence, condition, note });
const uuidList = (ids: string[]) => sql`(${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;

/** The moment a week's equipment list is taken at, as an SQL expression. */
export const rosterMoment = (weekEnding: SQL | string) =>
  sql`least(clock_timestamp(), ((${weekEnding}::date + 1)::timestamp at time zone ${timeZone()}))`;

/** Condition selecting the rows of item_state_history (alias h) in force at `moment` that describe an item a lab has to inspect. */
export const onRoster = (labId: string, moment: SQL) => sql`
  h.lab_id = ${labId} and h.valid_from <= ${moment} and (h.valid_to is null or ${moment} < h.valid_to)
  and h.lifecycle = 'active' and not h.archived and h.kind <> 'supply'`;

/**
 * A lab's inspection for one week: every item the lab had on the report date, with this week's check or
 * last time's result for reference. The list comes from the dated history of each item, so an item added,
 * moved, retired or recounted later does not change what an earlier week had to cover.
 */
export async function getWeek(db: Tx, actor: Actor, labId: string, weekEnding: string): Promise<WeekView> {
  if (!isDate(weekEnding) || !isFriday(weekEnding)) throw validation([{ path: "weekEnding", message: "Reporting weeks end on a Friday." }]);
  const lab = rows<LabRef>(await db.execute(sql`select id, code, name from labs where id = ${labId}`))[0];
  if (!lab) throw notFound("That site no longer exists.");

  // Fixed once, so every query below looks at the same moment.
  const rosterAt = rows<{ at: string }>(await db.execute(sql`select to_char(${rosterMoment(weekEnding)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`))[0]!.at;
  const moment = sql`${rosterAt}::timestamptz`;

  const inspection = rows<NonNullable<WeekView["inspection"]>>(
    await db.execute(sql`select id, status, version from inspections where lab_id = ${labId} and week_ending = ${weekEnding}`),
  )[0] ?? null;
  const items = rows<WeekRow["item"] & { since: string | null; assumed: boolean }>(
    await db.execute(sql`
      select i.id, i.tag, n.name, h.kind, h.tracking, h.quantity, i.model, i.location, i.whole_site as "wholeSite", ${placePath(sql`i.place_id`)} as "placePath",
        (h.assumed and ${moment} < h.recorded_at) as assumed,
        case when i.lab_id <> h.lab_id then 'has since moved to another site' when i.archived_at is not null then 'has since been archived'
             when i.lifecycle <> 'active' then 'has since been marked ' || i.lifecycle
             when i.quantity <> h.quantity then 'now holds ' || i.quantity || ' (it held ' || h.quantity || ' then)' end as since
      from item_state_history h join items i on i.id = h.item_id join item_names n on n.id = i.name_id
      where ${onRoster(labId, moment)}
      order by regexp_replace(lower(i.tag), '[0-9]+$', ''), coalesce(nullif(substring(i.tag from '[0-9]+$'), ''), '0')::numeric, i.id`),
  );
  const onList = new Set(items.map((item) => item.id));

  const current = inspection
    ? rows<ObservationRow>(await db.execute(sql`select ${observationColumns} where o.inspection_id = ${inspection.id} and o.superseded_at is null order by o.created_at, (o.presence <> 'present'), (o.condition <> 'working'), o.quantity desc, o.id`))
    : [];
  const revisions = new Map(
    inspection
      ? rows<{ itemId: string; revision: number }>(
          await db.execute(sql`select item_id as "itemId", count(*)::int as revision from observations where inspection_id = ${inspection.id} group by item_id`),
        ).map((entry) => [entry.itemId, entry.revision])
      : [],
  );
  // Checked this week but not on the list on the report date (it left the lab, or was retired, before the week ended).
  // Taken from the observations just read, so every such row has its result.
  const departedIds = [...new Set(current.map((entry) => entry.itemId).filter((id) => !onList.has(id)))];
  const departed = departedIds.length
    ? rows<WeekRow["item"] & { reason: string }>(
        await db.execute(sql`
          select i.id, i.tag, n.name, i.kind, i.tracking, i.quantity, i.model, i.location, i.whole_site as "wholeSite", ${placePath(sql`i.place_id`)} as "placePath",
            case when i.lab_id <> ${labId} then 'has moved to another site' when i.archived_at is not null then 'has been archived'
                 when i.lifecycle <> 'active' then 'has been marked ' || i.lifecycle else 'was not on this site''s list on the report date' end as reason
          from items i join item_names n on n.id = i.name_id where i.id in ${uuidList(departedIds)} order by i.tag`),
      )
    : [];
  // For each item on the list, the entries of the most recent earlier week in which it was actually recorded.
  const previousWhere = sql`o.superseded_at is null and ins.week_ending < ${weekEnding} and o.item_id in ${uuidList(items.map((item) => item.id))}
            and ins.week_ending = (
              select max(i2.week_ending) from observations o2 join inspections i2 on i2.id = o2.inspection_id
              where o2.item_id = o.item_id and o2.superseded_at is null and i2.week_ending < ${weekEnding})`;
  const previous = items.length
    ? rows<ObservationRow>(
        await db.execute(sql`
          select ${observationColumns}
          where ${previousWhere}
          order by o.created_at, (o.presence <> 'present'), (o.condition <> 'working'), o.quantity desc, o.id`),
      )
    : [];
  // An assessment made after that earlier result: confirming the result unchanged would quietly undo it.
  const newer = new Map(
    items.length
      ? rows<{ itemId: string; ref: string; at: string }>(
          await db.execute(sql`
            select p.item_id as "itemId", 'A-' || a.number as ref, to_char(a.assessed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
            from (select o.item_id, max(o.checked_at) as at from observations o join inspections ins on ins.id = o.inspection_id where ${previousWhere} group by o.item_id) p
            join lateral (
              select x.number, x.assessed_at from assessments x where x.item_id = p.item_id and x.superseded_at is null
              order by x.assessed_at desc, x.created_at desc, x.id desc limit 1
            ) a on a.assessed_at > p.at`),
        ).map(({ itemId, ...found }) => [itemId, found])
      : [],
  );

  const out = new Map(
    items.length
      ? rows<{ itemId: string; n: number }>(
          await db.execute(sql`select item_id as "itemId", sum(quantity - returned_quantity)::int as n from checkouts where status = 'active' and item_id in ${uuidList(items.map((item) => item.id))} group by item_id`),
        ).map((entry) => [entry.itemId, entry.n])
      : [],
  );

  const totals: WeekView["totals"] = { working: 0, needsRepair: 0, notWorking: 0, incomplete: 0, notTested: 0, present: 0, missing: 0, loaned: 0, underRepair: 0 };
  const conditionKey = { working: "working", needs_repair: "needsRepair", not_working: "notWorking", incomplete: "incomplete", not_tested: "notTested" } as const;
  const presenceKey = { present: "present", missing: "missing", loaned: "loaned", under_repair: "underRepair" } as const;
  const latest = (list: ObservationRow[]) => list.reduce((max, entry) => (entry.checkedAt > max ? entry.checkedAt : max), "");
  const asCurrent = (now: ObservationRow[]) => ({
    groups: now.map(group), checkedAt: latest(now), checkedBy: now.at(-1)?.checkedBy ?? "",
    carried: now.every((entry) => entry.carried), autoCarried: now.every((entry) => entry.autoCarried),
  });

  let checkedUnits = 0;
  let itemsChecked = 0;
  let withIssues = 0;
  const result: WeekRow[] = items.map(({ since, assumed, ...item }) => {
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
    const checkedOut = out.get(item.id) ?? 0;
    // Only a complete earlier result can be confirmed: its groups must still account for every unit. Nor can one
    // that a newer assessment has overtaken, or one whose On loan units are no longer the number checked out.
    const complete = before.reduce((sum, entry) => sum + entry.quantity, 0) === item.quantity;
    const newerAssessment = newer.get(item.id) ?? null;
    const loanChanged = before.filter((entry) => entry.presence === "loaned").reduce((sum, entry) => sum + entry.quantity, 0) !== checkedOut;
    return {
      item,
      current: now.length ? asCurrent(now) : null,
      previous: before.length
        ? {
            weekEnding: before[0]!.weekEnding,
            checkedAt: latest(before),
            checkedBy: before.at(-1)!.checkedBy,
            groups: before.map(group),
            canConfirm: complete && !newerAssessment && !loanChanged,
            complete,
            newerAssessment,
            loanChanged,
          }
        : null,
      uncheckedQuantity: item.quantity - seen,
      overQuantity: Math.max(0, recorded - item.quantity),
      checkedOut,
      revision: revisions.get(item.id) ?? 0,
      departed: null,
      since,
      assumed,
    };
  });
  for (const { reason, ...item } of departed) {
    const now = current.filter((entry) => entry.itemId === item.id);
    result.push({
      item: { ...item, quantity: now.reduce((sum, entry) => sum + entry.quantity, 0) },
      current: asCurrent(now),
      previous: null,
      uncheckedQuantity: 0,
      overQuantity: 0,
      checkedOut: 0,
      revision: revisions.get(item.id) ?? 0,
      departed: reason,
      since: null,
      assumed: false,
    });
  }

  return {
    lab,
    weekEnding,
    ref: weekLabel(lab.code, weekEnding),
    inspection,
    rosterAt,
    rows: result,
    progress: { items: items.length, itemsChecked, units: items.reduce((sum, item) => sum + item.quantity, 0), checkedUnits, withIssues },
    totals,
  };
}
