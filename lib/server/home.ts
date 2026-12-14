import { sql } from "drizzle-orm";
import type { Kind } from "@/lib/domain/tags";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { administratorNames, visibleLabs, type LabRef } from "./access";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";
import { listInventory, type ItemRow } from "./inventory";
import { getSettings, type Settings } from "./settings";

export type HomeSummary = {
  user: Actor;
  labs: LabRef[];
  /** Active items per visible lab, keyed by lab ID. */
  labItemCounts: Record<string, number>;
  canAddItems: boolean;
  /** Why Add item is unavailable, when it is. */
  addItemBlock: null | "technician-no-labs" | "approver-read-only" | "requester";
  administrators: string[];
  /** Administrators only: technicians who cannot work yet because no lab is assigned. */
  techniciansWithoutLabs: { id: string; name: string }[];
  recentItems: ItemRow[];
  /** The lab and kind this user saved last, offered as the starting choice next time. */
  lastUsed: { labId: string; kind: Kind } | null;
  changeCursor: number;
  /** Settings the screens use: the organisation name, the default currency and the reminder periods. */
  settings: Settings;
  /** Counts for the dashboard tiles, limited to what this user may see. */
  stats: { equipment: number; tools: number; supplies: number; labs: number; staff: number | null };
  /** Latest recorded changes in the visible labs, newest first. */
  activity: { at: string; actor: string; action: string; itemId: string | null; tag: string | null; name: string | null; lab: string | null }[];
  /** This week's inspection per visible lab, keyed by lab ID. A lab with no entry has not been started. */
  weeks: Record<string, { status: "draft" | "submitted" | "returned" | "approved"; checked: number }>;
};

export async function homeSummary(db: Db, actor: Actor): Promise<HomeSummary> {
  const labs = await visibleLabs(db, actor);
  const administrators = await administratorNames(db);
  const techniciansWithoutLabs =
    actor.role === "administrator" && !actor.localWorkspace
      ? rows<{ id: string; name: string }>(
          await db.execute(sql`
            select u.id, u.name from users u
            where u.role = 'technician' and u.active
              and not exists (select 1 from lab_assignments a join labs l on l.id = a.lab_id where a.user_id = u.id and l.archived_at is null)
            order by u.name`),
        )
      : [];
  const addItemBlock =
    actor.role === "requester" ? "requester" : actor.role === "approver" ? "approver-read-only" : actor.role === "technician" && labs.length === 0 ? "technician-no-labs" : null;
  // A requester's account reads no inventory at all: the sites it may report against are named, nothing in them is listed.
  const page = actor.role === "requester" ? { items: [], changeCursor: 0 } : await listInventory(db, actor, { limit: 5 });
  if (actor.role === "requester") {
    return {
      weeks: {}, stats: { equipment: 0, tools: 0, supplies: 0, labs: labs.length, staff: null }, activity: [], user: actor, labs, labItemCounts: {},
      canAddItems: false, addItemBlock, administrators, techniciansWithoutLabs: [], recentItems: [], lastUsed: null, changeCursor: 0, settings: await getSettings(db),
    };
  }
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
  const staff =
    actor.role === "administrator" && !actor.localWorkspace ? Number(rows<{ n: string }>(await db.execute(sql`select count(*) as n from users where active`))[0]?.n ?? 0) : null;
  const activity = labList
    ? rows<HomeSummary["activity"][number]>(
        await db.execute(sql`
          select to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at, coalesce(u.name, 'System') as actor, e.action,
            -- An item deleted for good has no page to link to; its entries name it from what the audit trail recorded.
            case when e.entity = 'item' and i.id is not null then e.entity_id end as "itemId", i.tag,
            coalesce(n.name, case when e.entity = 'lab' then l.name end, e.detail ->> 'label', nullif(concat_ws(' ', e.detail ->> 'tag', e.detail ->> 'name'), '')) as name,
            l.code || ' – ' || l.name as lab
          from audit_events e
          left join users u on u.id = e.actor_id
          left join labs l on l.id = e.lab_id
          left join items i on e.entity = 'item' and i.id::text = e.entity_id
          left join item_names n on n.id = i.name_id
          where e.lab_id in ${labList} and e.entity in ('item', 'lab')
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
    stats: { equipment: countOf("equipment"), tools: countOf("tool"), supplies: countOf("supply"), labs: labs.length, staff },
    activity,
    user: actor,
    labs,
    labItemCounts: Object.fromEntries(counts.map((row) => [row.lab_id, Number(row.n)])),
    canAddItems: addItemBlock === null,
    addItemBlock,
    administrators,
    techniciansWithoutLabs,
    recentItems: page.items,
    lastUsed: last && labs.some((lab) => lab.id === last.labId) ? last : null,
    changeCursor: page.changeCursor,
    settings: await getSettings(db),
  };
}
