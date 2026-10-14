/**
 * What needs someone's attention, and messages for one person.
 *
 * Reminders (overdue work, late deliveries, expiring licences ...) are not stored: they are counted from
 * the records each time, so they can never go stale or be missed because a job did not run.
 * Notifications are stored, because they report an event to one person: they are written inside the
 * transaction of the change they report.
 */
import { sql, type SQL } from "drizzle-orm";
import { TERMINAL } from "@/lib/domain/work-status";
import { todayIn } from "@/lib/domain/weeks";
import { visibleLabs, seesAllSites } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { getSettings } from "./settings";
import { ticketCounts } from "./tickets";

export type AttentionLine = {
  key: string;
  /** Says what is counted, and of what, so two numbers are never mistaken for the same measure. */
  label: string;
  count: number;
  href: string;
  tone: "bad" | "warn" | "info";
};



/** Everything in the person's labs that is waiting for someone, with a link to the list that shows it. Only non-zero lines. */
export async function attention(tx: Tx, actor: Actor): Promise<AttentionLine[]> {
  // Tickets first, for everyone, counted the same way the ticket queues count them.
  const tickets = await ticketLines(tx, actor);
  // A requester's account is told about its tickets and nothing about inventory, work or stock.
  if (actor.role === "requester") return tickets;
  return [...tickets, ...(await assetAttention(tx, actor))];
}

async function ticketLines(tx: Tx, actor: Actor): Promise<AttentionLine[]> {
  const counts = await ticketCounts(tx, actor);
  const lines: AttentionLine[] = [];
  const add = (key: string, count: number, label: string, href: string, tone: AttentionLine["tone"]) => count > 0 && lines.push({ key, count, label, href, tone });
  if (counts.support) {
    add("tickets_overdue", counts.overdue, "open tickets past their due date", "/tickets?view=overdue", "bad");
    add("tickets_unassigned", counts.unassigned, "open tickets not yet given to anyone", "/tickets?view=unassigned", "warn");
    add("tickets_assigned", counts.assigned, "open tickets assigned to you", "/tickets?view=assigned", "info");
  }
  const toConfirm = Number(rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from tickets where requester_id = ${actor.id} and status = 'resolved'`))[0]?.n ?? 0);
  add("tickets_confirm", toConfirm, "of your tickets resolved and waiting for you to confirm", "/tickets?view=mine&status=resolved", "info");
  return lines;
}

async function assetAttention(tx: Tx, actor: Actor): Promise<AttentionLine[]> {
  const labs = (await visibleLabs(tx, actor)).map((lab) => lab.id);
  const all = seesAllSites(actor);
  if (!all && labs.length === 0) return mine(tx, actor);
  const inLabs = (column: string): SQL => (all ? sql`true` : sql`${sql.raw(column)} in (${sql.join(labs.map((id) => sql`${id}::uuid`), sql`, `)})`);
  const today = todayIn();
  const { licenceWarningDays } = await getSettings(tx);
  const one = async (query: SQL) => Number(rows<{ n: number }>(await tx.execute(query))[0]?.n ?? 0);
  const terminal = sql`(${sql.join(TERMINAL.map((key) => sql`${key}`), sql`, `)})`;
  const openWork = sql`from work_orders w join items i on i.id = w.item_id join ref_options st on st.id = w.status_id join ref_options pr on pr.id = w.priority_id
    where ${inLabs("i.lab_id")} and (st.seed_key is null or st.seed_key not in ${terminal})`;
  // The latest current assessment of each item, the same one the inventory list shows.
  const latest = sql`
    select i.id as item_id, i.kind, i.pool_revision, la.id as assessment_id, la.pool_revision as assessed_revision
    from items i left join lateral (
      select a.id, a.pool_revision from assessments a where a.item_id = i.id and a.superseded_at is null order by a.assessed_at desc, a.created_at desc, a.id desc limit 1) la on true
    where ${inLabs("i.lab_id")} and i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply'`;

  const lines: AttentionLine[] = [];
  const add = (key: string, count: number, label: string, href: string, tone: AttentionLine["tone"]) => count > 0 && lines.push({ key, count, label, href, tone });

  add("work_overdue", await one(sql`select count(*)::int as n ${openWork} and w.due_date < ${today}::date`), "work orders past their due date", "/actions", "bad");
  add("work_urgent", await one(sql`select count(*)::int as n ${openWork} and pr.seed_key in ('priority.critical', 'priority.high')`), "open work orders of high or critical priority", "/actions", "warn");
  add(
    "not_working",
    await one(sql`
      select count(*)::int as n from (${latest}) x
      where exists (select 1 from assessment_groups g join ref_options f on f.id = g.functional_condition_id where g.assessment_id = x.assessment_id and f.seed_key = 'functional_condition.not_working')`),
    "items with units not working in their latest assessment",
    "/inventory",
    "bad",
  );
  add("not_assessed", await one(sql`select count(*)::int as n from (${latest}) x where x.assessment_id is null`), "equipment and tool records never assessed", "/inventory?cond=none", "info");
  add(
    "pool_changed",
    await one(sql`select count(*)::int as n from (${latest}) x where x.assessment_id is not null and x.assessed_revision is distinct from x.pool_revision`),
    "items whose number of units changed since they were assessed",
    "/inventory",
    "warn",
  );
  add(
    "checkouts_overdue",
    await one(sql`select count(*)::int as n from checkouts c join items i on i.id = c.item_id where ${inLabs("i.lab_id")} and c.status = 'active' and c.due_date < ${today}::date`),
    "checkouts past their due date",
    "/checkouts",
    "bad",
  );
  add(
    "transfers_open",
    await one(sql`
      select count(*)::int as n from transfer_orders o
      where o.status in ('in_transit', 'partially_received', 'closed_unresolved') and (${inLabs("o.from_lab_id")} or ${inLabs("o.to_lab_id")})`),
    "transfers with something not yet received or accounted for",
    "/transfers",
    "warn",
  );
  add(
    "licences_expiring",
    await one(sql`select count(*)::int as n from licences c where ${inLabs("c.lab_id")} and c.archived_at is null and c.expiry_date is not null and c.expiry_date <= ${today}::date + ${licenceWarningDays}::int`),
    `licences expired or expiring within ${licenceWarningDays} days`,
    "/licences",
    "warn",
  );
  add(
    "purchases_late",
    await one(sql`select count(*)::int as n from purchase_requests p where ${inLabs("p.lab_id")} and p.status in ('ordered', 'partly_received') and p.expected_date < ${today}::date`),
    "orders past their expected delivery date",
    "/purchases",
    "bad",
  );
  add(
    "purchases_to_order",
    await one(sql`select count(*)::int as n from purchase_requests p where ${inLabs("p.lab_id")} and p.status = 'approved'`),
    "approved purchase requests not ordered yet",
    "/purchases",
    "info",
  );
  if (all) {
    add("reviews", await one(sql`select count(*)::int as n from inspections ins where ins.status = 'submitted' and ins.submitted_by <> ${actor.id}`), "weekly reports waiting for review", "/reports", "info");
    add("purchases_to_decide", await one(sql`select count(*)::int as n from purchase_requests p where p.status = 'requested' and p.requester_id <> ${actor.id}`), "purchase requests waiting for a decision", "/purchases", "info");
  } else {
    add("returned", await one(sql`select count(*)::int as n from inspections ins where ${inLabs("ins.lab_id")} and ins.status = 'returned'`), "weekly reports returned for changes", "/reports", "warn");
    add("requests_open", await one(sql`select count(*)::int as n from checkout_requests r join items i on i.id = r.item_id where ${inLabs("i.lab_id")} and r.status in ('pending', 'partly_fulfilled')`), "requests for equipment waiting to be handed out", "/checkouts", "info");
  }
  return [...lines, ...(await mine(tx, actor))];
}

/** Things waiting for this person in particular, whatever labs they are assigned to. */
async function mine(tx: Tx, actor: Actor): Promise<AttentionLine[]> {
  const waiting = Number(rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from checkouts where recipient_user_id = ${actor.id} and status = 'active' and acceptance = 'pending'`))[0]?.n ?? 0);
  return waiting > 0 ? [{ key: "awaiting_me", count: waiting, label: "handovers waiting for you to confirm", href: "/checkouts", tone: "info" }] : [];
}

// ---- notifications ----------------------------------------------------------

export type Notification = { id: string; kind: string; title: string; href: string; createdAt: string; read: boolean };

/**
 * Tells one person about something that has just been saved. Call inside the transaction of the change.
 * `dedupeKey` identifies the event; the same event never produces a second message for the same person.
 * Nobody is notified of their own action.
 */
export async function notify(tx: Tx, actor: Actor, userId: string | null | undefined, kind: string, title: string, href: string, dedupeKey: string): Promise<void> {
  if (!userId || userId === actor.id) return;
  await tx.execute(sql`
    insert into notifications (user_id, kind, title, href, dedupe_key) values (${userId}, ${kind}, ${title.slice(0, 300)}, ${href}, ${dedupeKey})
    on conflict (user_id, dedupe_key) do nothing`);
}

export async function listNotifications(tx: Tx, actor: Actor, after?: string): Promise<{ notifications: Notification[]; unread: number; nextCursor: string | null }> {
  const PAGE = 50;
  const before = after && !Number.isNaN(Date.parse(after)) ? sql`and n.created_at < ${after}::timestamptz` : sql``;
  const found = rows<Notification & { at: string }>(
    await tx.execute(sql`
      select n.id, n.kind, n.title, n.href, to_char(n.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt", (n.read_at is not null) as read,
        to_char(n.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from notifications n where n.user_id = ${actor.id} ${before} order by n.created_at desc, n.id limit ${PAGE + 1}`),
  );
  const shown = found.slice(0, PAGE);
  return {
    notifications: shown.map(({ at: _at, ...entry }) => entry),
    unread: await unreadCount(tx, actor),
    nextCursor: found.length > PAGE ? shown.at(-1)!.at : null,
  };
}

export async function unreadCount(tx: Tx, actor: Actor): Promise<number> {
  return Number(rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from notifications where user_id = ${actor.id} and read_at is null`))[0]?.n ?? 0);
}

/** Marks the person's own notifications as read: the ones named, or all of them. */
export function parseNotificationRead(payload: unknown): { ids: string[] | null } {
  const source = (payload ?? {}) as Record<string, unknown>;
  const ids = Array.isArray(source.ids) ? source.ids.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 200) : null;
  return { ids };
}
export async function runNotificationRead(tx: Tx, actor: Actor, input: { ids: string[] | null }) {
  const which = input.ids ? (input.ids.length ? sql`and id in (${sql.join(input.ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`and false`) : sql``;
  await tx.execute(sql`update notifications set read_at = now() where user_id = ${actor.id} and read_at is null ${which}`);
  return { unread: await unreadCount(tx, actor) };
}
