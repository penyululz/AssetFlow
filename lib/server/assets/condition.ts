/**
 * One lookup for an item's current condition: the newer of its latest weekly result and its latest
 * assessment. Lists, Maintenance, Home and the checkout rules all read it from here, so they cannot disagree.
 *
 * Weekly side: the most recent inspection in which somebody looked at the item (draft, submitted or approved
 * alike). "Confirm unchanged" rows count; rows copied automatically from an earlier week never do, because
 * nobody looked. Nor does a week whose every row for the item says On loan and not tested: it records custody,
 * not condition, so it never replaces an older record. The one inspection is chosen first, by week and then by
 * the latest check, and only its rows are then gathered (through `observations_inspection_item_idx`), so the
 * lookup does not grow with the weeks of history. Its date is the latest `checked_at` among those rows. The
 * mapping from a weekly presence and condition to a functional key matches `weeklyFunctionalKey` in
 * lib/domain/condition.ts; a test compares the two for every combination the database allows.
 *
 * `matches_pool` is false when the number of units has changed since the record was made, or when the record's
 * groups add up to more units than the item has: such a record cannot establish anything about today's units.
 * On the same moment the assessment wins (the same rule as `pickCurrent`).
 */
import { sql, type SQL } from "drizzle-orm";
import type { CurrentCondition } from "@/lib/domain/condition";
import { rows, type Tx } from "../db";
import { iso } from "../query-helpers";

const WORKING = "functional_condition.working";
const PARTLY = "functional_condition.partially_working";
const BROKEN = "functional_condition.not_working";

/**
 * Exposes cc.source, cc.at, cc.label, cc.matches_pool, cc.groups ([{quantity, functionalKey}]) and cc.on_loan (units
 * the weekly result shows On loan and not tested; 0 for an assessment) for the item `i`.
 */
export const currentConditionJoin = sql`left join lateral (
    select c.source, c.at, c.label, c.matches_pool, c.groups, c.on_loan from (
      select 'weekly'::text as source, w.at, 'the weekly check'::text as label,
        (w.revisions_ok and w.units <= i.quantity) as matches_pool, w.groups, w.on_loan, 1 as pref
      from (
        -- the one inspection: the latest week in which somebody looked at the item
        select o.inspection_id from observations o join inspections ins on ins.id = o.inspection_id
        where o.item_id = i.id and o.superseded_at is null and not o.auto_carried
          and not (o.presence = 'loaned' and o.condition = 'not_tested')
        order by ins.week_ending desc, o.checked_at desc limit 1
      ) pick cross join lateral (
        select max(o.checked_at) as at,
          bool_and(o.pool_revision is null or o.pool_revision = i.pool_revision) as revisions_ok,
          sum(o.quantity)::int as units,
          coalesce(sum(o.quantity) filter (where o.presence = 'loaned' and o.condition = 'not_tested'), 0)::int as on_loan,
          jsonb_agg(jsonb_build_object('quantity', o.quantity, 'functionalKey', case
              when o.presence in ('missing', 'under_repair') then ${BROKEN}::text
              when o.condition = 'working' then ${WORKING}::text
              when o.condition in ('needs_repair', 'incomplete') then ${PARTLY}::text
              when o.condition = 'not_working' then ${BROKEN}::text
              else null end) order by o.created_at, o.id) as groups
        from observations o
        where o.inspection_id = pick.inspection_id and o.item_id = i.id and o.superseded_at is null and not o.auto_carried
      ) w
      union all
      (select 'assessment'::text, a.assessed_at, 'assessment A-' || a.number,
        (a.pool_revision is not null and a.pool_revision = i.pool_revision
          and coalesce((select sum(g.quantity) from assessment_groups g where g.assessment_id = a.id), 0) <= i.quantity),
        (select coalesce(jsonb_agg(jsonb_build_object('quantity', g.quantity, 'functionalKey', f.seed_key) order by g.sort_order, g.id), '[]'::jsonb)
          from assessment_groups g left join ref_options f on f.id = g.functional_condition_id where g.assessment_id = a.id),
        0, 0
      from assessments a where a.item_id = i.id and a.superseded_at is null
      order by a.assessed_at desc, a.created_at desc, a.id desc limit 1)
    ) c
    order by c.at desc, c.pref asc limit 1
  ) cc on true`;

/** True while any group of the item's current condition has one of these functional keys. */
export const currentHasGroup = (keys: string[]): SQL =>
  sql`exists (select 1 from jsonb_array_elements(cc.groups) e where e->>'functionalKey' in (${sql.join(keys.map((key) => sql`${key}`), sql`, `)}))`;

/** The current condition of one item, read with the same lookup as the lists. Null when nothing was recorded. */
export async function readCurrentCondition(tx: Tx, itemId: string): Promise<CurrentCondition | null> {
  const found = rows<{ source: CurrentCondition["source"] | null; at: string | null; label: string | null; matchesPool: boolean | null; groups: CurrentCondition["groups"] | null; onLoan: number | null }>(
    await tx.execute(sql`
      select cc.source, ${iso(sql`cc.at`)} as at, cc.label, cc.matches_pool as "matchesPool", cc.groups, cc.on_loan as "onLoan"
      from items i ${currentConditionJoin} where i.id = ${itemId}`),
  )[0];
  return found?.source
    ? { source: found.source, at: found.at!, label: found.label!, matchesPool: found.matchesPool === true, groups: found.groups ?? [], onLoanUnestablished: found.onLoan ?? 0 }
    : null;
}
