import { sql } from "drizzle-orm";
import type { Kind } from "@/lib/domain/tags";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { activeLabs, type LabRef, type LabScope } from "./sites/labs";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";
import { listInventory, type ItemRow } from "./assets/inventory";
import { getSettings, type Settings } from "./settings";

export type HomeSummary = {
  user: Actor;
  labs: LabRef[];
  /** Active items per lab, keyed by lab ID. */
  labItemCounts: Record<string, number>;
  /** Whether records may be added and changed. Always true: the local workspace is the only person who uses AssetFlow. */
  canAddItems: true;
  recentItems: ItemRow[];
  /** The lab and kind this user saved last, offered as the starting choice next time. */
  lastUsed: { labId: string; kind: Kind } | null;
  changeCursor: number;
  /** Settings the screens use: the organisation name, the default currency and the reminder periods. */
  settings: Settings;
  /** Counts for the dashboard tiles. */
  stats: { equipment: number; tools: number; supplies: number; labs: number };
  /** Latest recorded changes in the sites, newest first. `ref` and `auditId` are the audit's, for a finished audit. */
  activity: { at: string; actor: string; action: string; itemId: string | null; tag: string | null; name: string | null; lab: string | null; ref: string | null; auditId: string | null }[];
  /** This week's inspection per lab, keyed by lab ID. A lab with no entry has not been started. */
  weeks: Record<string, { status: "draft" | "submitted" | "returned" | "approved"; checked: number }>;
};

export async function homeSummary(db: Db, actor: Actor, allowed: LabScope = "all"): Promise<HomeSummary> {
  // Every figure below is drawn from these sites only.
  const labs = await activeLabs(db, allowed);
  const page = await listInventory(db, actor, { limit: 5 }, allowed);
  const counts = labs.length
    ? rows<{ lab_id: string; n: string }>(
        await db.execute(sql`select lab_id, count(*) as n from items where archived_at is null and lifecycle = 'active' and lab_id in (${sql.join(labs.map((lab) => sql`${lab.id}::uuid`), sql`, `)}) group by lab_id`),
      )
    : [];
  const last = rows<{ labId: string; kind: Kind }>(
    await db.execute(sql`select lab_id as "labId", kind from items where created_by = ${actor.id} order by created_at desc limit 1`),
  )[0];
  const labList = labs.length ? sql`(${sql.join(labs.map((lab) => sql`${lab.id}::uuid`), sql`, `)})` : null;
  const kinds = labList
    ? rows<{ kind: Kind; n: string }>(await db.execute(sql`select kind, count(*) as n from items where archived_at is null and lifecycle = 'active' and lab_id in ${labList} group by kind`))
    : [];
  const countOf = (kind: Kind) => Number(kinds.find((row) => row.kind === kind)?.n ?? 0);
  const activity = labList
    ? rows<HomeSummary["activity"][number]>(
        await db.execute(sql`
          select to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at, coalesce(u.name, 'System') as actor, e.action,
            -- An item deleted for good has no page to link to; its entries name it from what the audit trail recorded.
            case when e.entity = 'item' and i.id is not null then e.entity_id end as "itemId", i.tag,
            coalesce(n.name, case when e.entity = 'lab' then l.name end, e.detail ->> 'label', nullif(concat_ws(' ', e.detail ->> 'tag', e.detail ->> 'name'), '')) as name,
            l.code || ' – ' || l.name as lab,
            case when e.entity = 'audit' then e.detail ->> 'ref' end as ref,
            case when e.entity = 'audit' then e.entity_id end as "auditId"
          from audit_events e
          left join users u on u.id = e.actor_id
          left join labs l on l.id = e.lab_id
          left join items i on e.entity = 'item' and i.id::text = e.entity_id
          left join item_names n on n.id = i.name_id
          -- A finished audit is one line here; the "verified" line it writes on each item stays in that item's history.
          where e.lab_id in ${labList} and (e.entity in ('item', 'lab') or (e.entity = 'audit' and e.action = 'audit.finish'))
            and e.action <> 'item.verified'
          order by e.id desc limit 8`),
      )
    : [];
  const weeks = labList
    ? rows<{ lab_id: string; status: HomeSummary["weeks"][string]["status"]; checked: string }>(
        await db.execute(sql`
          select i.lab_id, i.status,
            (select count(distinct o.item_id) from observations o where o.inspection_id = i.id and o.superseded_at is null) as checked
          from inspections i
          where i.week_ending = ${fridayOnOrAfter(todayIn())}::date and i.lab_id in ${labList}`),
      )
    : [];
  return {
    weeks: Object.fromEntries(weeks.map((row) => [row.lab_id, { status: row.status, checked: Number(row.checked) }])),
    stats: { equipment: countOf("equipment"), tools: countOf("tool"), supplies: countOf("supply"), labs: labs.length },
    activity,
    user: actor,
    labs,
    labItemCounts: Object.fromEntries(counts.map((row) => [row.lab_id, Number(row.n)])),
    canAddItems: true,
    recentItems: page.items,
    lastUsed: last && labs.some((lab) => lab.id === last.labId) ? last : null,
    changeCursor: page.changeCursor,
    settings: await getSettings(db),
  };
}
