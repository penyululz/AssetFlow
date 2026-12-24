import { sql, type SQL } from "drizzle-orm";
import { can } from "@/lib/domain/permissions";
import { checkoutCapacity, type CurrentCondition, type HandoutState } from "@/lib/domain/condition";
import { reservable, windowProblem, type DateWindow } from "@/lib/domain/reservations";
import { isDate, todayIn } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { checkedOutUnits } from "./checkouts";
import { currentConditionJoin, readCurrentCondition } from "../assets/condition";
import { rows, snapshot, type Db, type Tx } from "../db";
import { iso, uuids } from "../query-helpers";
import { forbidden, validation } from "../errors";
import type { Principal } from "../principal";

/** The day after which a checkout with no due date is treated as held. */
export const OPEN_END = "9999-12-31";

/**
 * Units of an item reserved for other requests on any day of `window`: what each reservation still has to hand out.
 * Pending requests hold nothing. Call with the item row locked when the answer decides a write.
 */
export async function reservedUnits(tx: Tx, itemId: string, window: DateWindow, except: string | null = null) {
  return rows<{ n: number }>(await tx.execute(sql`
    select coalesce(sum(quantity - fulfilled_quantity), 0)::int as n from checkout_requests
    where item_id = ${itemId} and status in ('reserved', 'partly_fulfilled') and reserved_from is not null
      and reserved_from <= ${window.until} and ${window.from} <= reserved_until
      ${except ? sql`and id <> ${except}` : sql``}`))[0]!.n;
}

/** Open work that keeps an item from being lent: it is out of service, or a damaged return is not finished. */
export const loanHold=(itemId:SQL)=>sql`select 1 from work_orders w join ref_options st on st.id=w.status_id
    where w.item_id=${itemId} and (w.downtime_since is not null or
      (st.seed_key is distinct from 'work_status.completed' and exists(
        select 1 from audit_events e where e.action='checkout.return' and e.detail->>'repairId'=w.id::text))) limit 1`;

/**
 * How many units of an item can still be promised for a window. Units in someone's hands count as held until
 * they come back, units found not working are left out, and other reservations on overlapping days are taken away.
 */
export async function hasLoanHold(tx:Tx,itemId:string){
  const hold=await tx.execute(loanHold(sql`${itemId}`));
  return !!hold.rowCount;
}

/** What staff need to know before handing out these items. The save applies the same rules again under a lock. */
export async function handoutStates(db: Db, itemIds: string[]): Promise<Map<string, HandoutState>> {
  if (!itemIds.length) return new Map();
  const found = rows<{ id: string; quantity: number; tracking: string; checkedOut: number; activeWork: number; stopped: boolean; source: CurrentCondition["source"] | null; at: string; label: string; matchesPool: boolean | null; groups: CurrentCondition["groups"] | null; onLoan: number | null }>(
    await db.execute(sql`
      select i.id, i.quantity, i.tracking,
        (select coalesce(sum(c.quantity - c.returned_quantity), 0)::int from checkouts c where c.item_id = i.id and c.status = 'active') as "checkedOut",
        (select count(*)::int from work_orders w join ref_options st on st.id = w.status_id where w.item_id = i.id
          and (w.downtime_since is not null or st.seed_key in ('work_status.in_progress', 'work_status.under_testing', 'work_status.waiting_for_parts'))) as "activeWork",
        exists (${loanHold(sql`i.id`)}) as stopped,
        cc.source, ${iso(sql`cc.at`)} as at, cc.label, cc.matches_pool as "matchesPool", cc.groups, cc.on_loan as "onLoan"
      from items i ${currentConditionJoin} where i.id in ${uuids([...new Set(itemIds)])}`));
  return new Map(found.map((item) => [item.id, {
    quantity: item.quantity, checkedOut: item.checkedOut, individual: item.tracking === "individual", activeWork: item.activeWork, stopped: item.stopped,
    current: item.source ? { source: item.source, at: item.at, label: item.label, matchesPool: item.matchesPool === true, groups: item.groups ?? [], onLoanUnestablished: item.onLoan ?? 0 } : null,
  }]));
}

export async function reservableUnits(tx: Tx, item: { id: string; quantity: number; tracking: string }, window: DateWindow, except: string | null = null) {
  if(await hasLoanHold(tx,item.id)) return 0;
  const checkedOut = await checkedOutUnits(tx, item.id);
  const capacity = checkoutCapacity({ quantity: item.quantity, checkedOut, individual: item.tracking === "individual", activeWork: 0, current: await readCurrentCondition(tx, item.id), requested: 0 });
  const unusable = Math.max(0, item.quantity - checkedOut - capacity.usableFree);
  return reservable({ quantity: item.quantity, checkedOut, unusable, reserved: await reservedUnits(tx, item.id, window, except) });
}

/** One step in a request's history. Written in the same transaction as the change it records. */
export async function recordRequestStep(tx: Tx, actor: Actor, id: string, from: string | null, to: string, note: string | null = null, window: DateWindow | null = null) {
  await tx.execute(sql`
    insert into checkout_request_events (request_id, from_status, to_status, actor_id, note, reserved_from, reserved_until)
    values (${id}, ${from}, ${to}, ${actor.id}, ${note}, ${window?.from ?? null}, ${window?.until ?? null})`);
}

/** Reads a window from a query or payload; both ends or neither. */
export function readWindow(from: unknown, until: unknown, today = todayIn()): DateWindow {
  if (!isDate(from) || !isDate(until)) throw validation([{ path: "from", message: "Choose the first and last day." }]);
  const window = { from, until };
  const problem = windowProblem(window, today);
  if (problem) throw validation([{ path: problem.includes("past") ? "from" : "until", message: problem }]);
  return window;
}

export type CatalogueItem = { id: string; tag: string; name: string; quantity: number; available: number };

/**
 * What a person may ask to borrow at one site, and how many could still be promised for the dates. Only the tag,
 * the name and the counts: no place, custodian, serial number, cost, condition notes or files.
 */
export async function requestCatalogue(db: Db, principal: Principal, query: { labId: string; from: string; until: string; q?: string }) {
  const local = principal.kind !== "account";
  if (!local && !can(principal.grants, "loans.request", query.labId) && !can(principal.grants, "loans.handout", query.labId)) {
    throw forbidden("You cannot borrow equipment at this site.", "NOT_ALLOWED");
  }
  const window = readWindow(query.from, query.until);
  const search = (query.q ?? "").trim().slice(0, 80);
  return snapshot(db, async (tx) => {
    const found = rows<{ id: string; tag: string; name: string; quantity: number; tracking: string }>(await tx.execute(sql`
      select i.id, i.tag, n.name, i.quantity, i.tracking from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
      where i.lab_id = ${query.labId} and l.archived_at is null and i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply'
        and i.transit_order_id is null
        ${search ? sql`and (n.name ilike ${"%" + search.replace(/[\\%_]/g, (c) => "\\" + c) + "%"} or i.tag ilike ${search.replace(/[\\%_]/g, (c) => "\\" + c) + "%"})` : sql``}
      order by n.name, i.tag limit 51`));
    const items: CatalogueItem[] = [];
    for (const item of found.slice(0, 50)) {
      items.push({ id: item.id, tag: item.tag, name: item.name, quantity: item.quantity, available: await reservableUnits(tx, item, window) });
    }
    return { window, items, more: found.length > 50 };
  });
}
