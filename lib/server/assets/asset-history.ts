import { sql } from "drizzle-orm";
import { rows, type Db } from "../db";
import { labIn, type LabScope } from "../sites/labs";
import { notFound } from "../errors";

export type Timeline = Awaited<ReturnType<typeof assetHistory>>;
export async function assetHistory(db: Db, id: string, inventory: LabScope, repairs: LabScope, before: string | null) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw notFound("Asset unavailable.");
  const cursor = before && /^\d{1,18}$/.test(before) ? before : null;
  const found = rows<{ id:string; actor:string; at:string; action:string; outcome:string | null }>(await db.execute(sql`
    select h.id::text, h.actor, h.at, h.action, h.outcome from items i
    left join lateral (
      select e.id, coalesce(u.name,'System') as actor, e.at, e.action,
        case when e.action='workorder.service' and e.detail->>'kind' in ('start','pass','fail','return','repair') then e.detail->>'kind'
             when e.action='workorder.transition' and e.detail->>'to' ~ '^work_status[.][a-z_]+$' then split_part(e.detail->>'to','.',2) end as outcome
      from audit_events e left join users u on u.id=e.actor_id
      where ${labIn(sql`e.lab_id`,inventory)} and e.lab_id is not null
        ${cursor ? sql`and e.id < ${cursor}::bigint` : sql``}
        and ((e.entity='item' and e.entity_id=i.id::text and e.action like 'item.%')
          or (e.entity='workorder' and ${labIn(sql`i.lab_id`,repairs)} and ${labIn(sql`e.lab_id`,repairs)}
            and (e.detail->>'kind') is distinct from 'cost'
            and exists (select 1 from work_orders w where w.id::text=e.entity_id and w.item_id=i.id)))
      order by e.id desc limit 21
    ) h on true where i.id=${id} and ${labIn(sql`i.lab_id`,inventory)} order by h.id desc`));
  if (!found.length) throw notFound("Asset unavailable.");
  const events = found.filter(e => e.id).slice(0,20).map(({ actor, at, action, outcome }) => ({ actor, at, action, outcome }));
  return { events, next: found.length > 20 ? found[19]!.id : null };
}
