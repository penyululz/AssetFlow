/**
 * Tickets: requests for help, about an asset or about anything else.
 *
 * Who may see a ticket:
 *  - an administrator: every ticket;
 *  - a technician: tickets of the sites they are assigned to, tickets assigned to them, and their own;
 *  - anyone else (a requester, an approver): only the tickets they raised.
 * Who handles one ("support"): an administrator; a technician for a ticket of their sites or assigned to them.
 * Internal notes, their files and internal events are returned to support only. That is decided here, in the
 * query, for every list, count, detail, conversation, file and notification, never on the screen.
 */
import { sql, type SQL } from "drizzle-orm";
import { todayIn } from "@/lib/domain/weeks";
import { visibleLabs } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound } from "./errors";

export const TICKET_STATUSES = ["new", "triaged", "in_progress", "waiting", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
/** The ordinary way forward. Closing and reopening are their own actions, with their own rules. */
export const TICKET_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  new: ["triaged"],
  triaged: ["in_progress", "waiting"],
  in_progress: ["waiting", "resolved"],
  waiting: ["in_progress"],
  resolved: [],
  closed: [],
};
export const TICKET_VIEWS = ["mine", "unassigned", "assigned", "open", "waiting", "confirm", "overdue", "all"] as const;
export type TicketView = (typeof TICKET_VIEWS)[number];

export type Ticket = {
  id: string;
  ref: string;
  subject: string;
  description: string;
  status: TicketStatus;
  version: number;
  requesterId: string;
  requester: string;
  contactName: string | null;
  categoryId: string;
  category: string;
  priorityId: string;
  priority: string;
  priorityKey: string | null;
  assigneeId: string | null;
  assignee: string | null;
  labId: string | null;
  lab: string | null;
  itemId: string | null;
  itemTag: string | null;
  itemName: string | null;
  dueDate: string | null;
  overdue: boolean;
  waitingReason: string | null;
  resolution: string | null;
  closedReason: string | null;
  createdAt: string;
  lastActivityAt: string;
  /** Whether the person asking is the requester, and whether they may handle the ticket as support. */
  mine: boolean;
  canSupport: boolean;
};

const stamp = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
const uuids = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** The sites a technician supports, or null when the person supports every site (an administrator). */
async function supportSites(tx: Tx, actor: Actor): Promise<string[] | null> {
  if (actor.role === "administrator") return null;
  if (actor.role !== "technician") return [];
  return (await visibleLabs(tx, actor)).map((lab) => lab.id);
}

/** SQL that is true for the tickets this person may handle as support. `t` is the tickets alias. */
function supportSql(actor: Actor, sites: string[] | null): SQL {
  if (sites === null) return sql`true`;
  if (actor.role !== "technician") return sql`false`;
  return sites.length ? sql`(coalesce(t.assignee_id = ${actor.id}, false) or coalesce(t.lab_id in (${uuids(sites)}), false))` : sql`coalesce(t.assignee_id = ${actor.id}, false)`;
}
/** SQL that is true for the tickets this person may see at all. */
const visibleSql = (actor: Actor, sites: string[] | null): SQL => sql`(t.requester_id = ${actor.id} or ${supportSql(actor, sites)})`;

const columns = (actor: Actor, support: SQL, today: string) => sql`
  t.id, 'TKT-' || lpad(t.number::text, 6, '0') as ref, t.subject, t.description, t.status, t.version,
  t.requester_id as "requesterId", ru.name as requester, t.contact_name as "contactName",
  t.category_id as "categoryId", c.label as category, t.priority_id as "priorityId", p.label as priority, p.seed_key as "priorityKey",
  t.assignee_id as "assigneeId", au.name as assignee, t.lab_id as "labId", case when l.id is null then null else l.code || ' – ' || l.name end as lab,
  t.item_id as "itemId", i.tag as "itemTag", n.name as "itemName", t.due_date::text as "dueDate",
  (t.due_date is not null and t.due_date < ${today}::date and t.status not in ('resolved', 'closed')) as overdue,
  t.waiting_reason as "waitingReason", t.resolution, t.closed_reason as "closedReason",
  ${stamp("t.created_at")} as "createdAt", ${stamp("t.last_activity_at")} as "lastActivityAt",
  (t.requester_id = ${actor.id}) as mine, (${support}) as "canSupport"`;
const joins = sql`
  from tickets t
  join users ru on ru.id = t.requester_id
  join ref_options c on c.id = t.category_id
  join ref_options p on p.id = t.priority_id
  left join users au on au.id = t.assignee_id
  left join labs l on l.id = t.lab_id
  left join items i on i.id = t.item_id
  left join item_names n on n.id = i.name_id`;

const OPEN = sql`('new', 'triaged', 'in_progress', 'waiting')`;
function viewSql(view: TicketView, actor: Actor, support: SQL, today: string): SQL {
  switch (view) {
    case "mine":
      return sql`t.requester_id = ${actor.id}`;
    case "unassigned":
      return sql`${support} and t.assignee_id is null and t.status in ${OPEN}`;
    case "assigned":
      return sql`t.assignee_id = ${actor.id} and t.status in ${OPEN}`;
    case "open":
      return sql`${support} and t.status in ${OPEN}`;
    case "waiting":
      return sql`${support} and t.status = 'waiting'`;
    case "confirm":
      return sql`${support} and t.status = 'resolved'`;
    case "overdue":
      return sql`${support} and t.due_date < ${today}::date and t.status in ${OPEN}`;
    default:
      return sql`true`;
  }
}

export type TicketQuery = {
  view?: TicketView;
  q?: string;
  status?: string;
  categoryId?: string;
  priorityId?: string;
  assigneeId?: string;
  labId?: string;
  itemId?: string;
  dueBefore?: string;
  cursor?: string;
  limit?: number;
};

/** A page of the tickets the person may see, most recently active first, with the number that match in all. */
export async function listTickets(tx: Tx, actor: Actor, query: TicketQuery): Promise<{ tickets: Ticket[]; total: number; nextCursor: string | null }> {
  const sites = await supportSites(tx, actor);
  const support = supportSql(actor, sites);
  const today = todayIn();
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const offset = Math.max(Number.parseInt(query.cursor ?? "0", 10) || 0, 0);
  const filters: SQL[] = [visibleSql(actor, sites), viewSql(query.view ?? "all", actor, support, today)];
  const typed = (query.q ?? "").trim().slice(0, 120);
  if (typed) {
    const numbered = /^(?:tkt[-\s]?)?0*(\d{1,9})$/i.exec(typed);
    const like = `%${typed.replace(/[\\%_]/g, "\\$&")}%`;
    filters.push(numbered ? sql`(t.number = ${Number(numbered[1])} or t.subject ilike ${like})` : sql`t.subject ilike ${like}`);
  }
  if (query.status && (TICKET_STATUSES as readonly string[]).includes(query.status)) filters.push(sql`t.status = ${query.status}`);
  if (query.categoryId) filters.push(sql`t.category_id = ${query.categoryId}::uuid`);
  if (query.priorityId) filters.push(sql`t.priority_id = ${query.priorityId}::uuid`);
  if (query.assigneeId === "none") filters.push(sql`t.assignee_id is null`);
  else if (query.assigneeId) filters.push(sql`t.assignee_id = ${query.assigneeId}::uuid`);
  if (query.labId === "none") filters.push(sql`t.lab_id is null`);
  else if (query.labId) filters.push(sql`t.lab_id = ${query.labId}::uuid`);
  if (query.itemId) filters.push(sql`t.item_id = ${query.itemId}::uuid`);
  if (query.dueBefore) filters.push(sql`t.due_date <= ${query.dueBefore}::date`);
  const where = sql.join(filters, sql` and `);
  const found = rows<Ticket>(
    await tx.execute(sql`select ${columns(actor, support, today)} ${joins} where ${where} order by t.last_activity_at desc, t.id limit ${limit + 1} offset ${offset}`),
  );
  const total = Number(rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from tickets t where ${where}`))[0]?.n ?? 0);
  return { tickets: found.slice(0, limit), total, nextCursor: found.length > limit ? String(offset + limit) : null };
}

/** How many tickets are in each queue the person can open. Counted from the records every time. */
export async function ticketCounts(tx: Tx, actor: Actor): Promise<Record<TicketView, number> & { support: boolean }> {
  const sites = await supportSites(tx, actor);
  const support = supportSql(actor, sites);
  const today = todayIn();
  const visible = visibleSql(actor, sites);
  const count = (view: TicketView) => sql`count(*) filter (where ${viewSql(view, actor, support, today)})::int`;
  const found = rows<Record<TicketView, number>>(
    await tx.execute(sql`
      select ${count("mine")} as mine, ${count("unassigned")} as unassigned, ${count("assigned")} as assigned, ${count("open")} as open,
        ${count("waiting")} as waiting, ${count("confirm")} as confirm, ${count("overdue")} as overdue, count(*)::int as "all"
      from tickets t where ${visible}`),
  )[0]!;
  return { ...found, support: actor.role === "administrator" || actor.role === "technician" };
}

/** One ticket the person may see, or a refusal that does not say whether it exists. */
export async function getTicket(tx: Tx, actor: Actor, id: string): Promise<Ticket> {
  const sites = await supportSites(tx, actor);
  const found = rows<Ticket>(
    await tx.execute(sql`select ${columns(actor, supportSql(actor, sites), todayIn())} ${joins} where t.id = ${id}::uuid and ${visibleSql(actor, sites)}`),
  )[0];
  if (!found) throw notFound("That ticket does not exist, or it is not one you can open.");
  return found;
}

/** Checks a device's held IDs in one query, using the same visibility rule as ticket lists and details. */
export async function visibleTicketIds(tx: Tx, actor: Actor, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const sites = await supportSites(tx, actor);
  return rows<{ id: string }>(
    await tx.execute(sql`select t.id from tickets t where t.id in (${uuids(ids)}) and ${visibleSql(actor, sites)}`),
  ).map((ticket) => ticket.id);
}

export type TicketComment = { id: string; author: string; authorId: string; body: string; internal: boolean; at: string; attachments: TicketFile[] };
export type TicketFile = { id: string; fileId: string; name: string; mime: string; size: number; internal: boolean };
export type TicketEvent = { id: number; kind: string; actor: string; at: string; note: string | null; detail: Record<string, unknown> | null; internal: boolean };
export type TicketLink = {
  id: string;
  kind: "issue" | "workOrder";
  targetId: string;
  ref: string;
  title: string;
  /** The linked record's own state, shown beside the ticket's. A ticket's status never changes it, or the reverse. */
  status: string;
  itemId: string;
  itemTag: string;
};

const CONVERSATION_PAGE = 50;

/** A page of the conversation, oldest first. Internal notes are left out unless the person handles the ticket. */
export async function ticketConversation(tx: Tx, actor: Actor, ticket: Ticket, after?: string): Promise<{ comments: TicketComment[]; nextCursor: string | null }> {
  const hide = ticket.canSupport ? sql`` : sql`and not m.internal`;
  const offset = Math.max(Number.parseInt(after ?? "0", 10) || 0, 0);
  const found = rows<Omit<TicketComment, "attachments">>(
    await tx.execute(sql`
      select m.id, u.name as author, m.author_id as "authorId", m.body, m.internal, ${stamp("m.created_at")} as at
      from ticket_comments m join users u on u.id = m.author_id
      where m.ticket_id = ${ticket.id}::uuid ${hide} order by m.created_at, m.id limit ${CONVERSATION_PAGE + 1} offset ${offset}`),
  );
  const shown = found.slice(0, CONVERSATION_PAGE);
  const files = shown.length ? await ticketFiles(tx, ticket, sql`x.comment_id in (${uuids(shown.map((entry) => entry.id))})`) : [];
  return {
    comments: shown.map((entry) => ({ ...entry, attachments: files.filter((file) => file.commentId === entry.id).map(({ commentId: _commentId, ...file }) => file) })),
    nextCursor: found.length > CONVERSATION_PAGE ? String(offset + CONVERSATION_PAGE) : null,
  };
}

async function ticketFiles(tx: Tx, ticket: Ticket, which: SQL): Promise<(TicketFile & { commentId: string | null })[]> {
  const hide = ticket.canSupport ? sql`` : sql`and not x.internal`;
  return rows<TicketFile & { commentId: string | null }>(
    await tx.execute(sql`
      select x.id, x.file_id as "fileId", f.name, f.mime, f.size, x.internal, x.comment_id as "commentId"
      from ticket_attachments x join files f on f.id = x.file_id
      where x.ticket_id = ${ticket.id}::uuid and ${which} ${hide} order by x.added_at, x.id limit 200`),
  );
}

/** Everything beside the conversation: the files sent with the ticket itself, what it is linked to, and its history. */
export async function ticketDetail(tx: Tx, actor: Actor, id: string) {
  const ticket = await getTicket(tx, actor, id);
  const hide = ticket.canSupport ? sql`` : sql`and not e.internal`;
  const events = rows<TicketEvent>(
    await tx.execute(sql`
      select e.id, e.kind, u.name as actor, ${stamp("e.at")} as at, e.note, e.detail, e.internal
      from ticket_events e join users u on u.id = e.actor_id
      where e.ticket_id = ${ticket.id}::uuid ${hide} order by e.id desc limit 200`),
  ).reverse();
  // Linked work is shown to whoever handles the ticket. The requester sees only that work is linked, through the timeline.
  const links = ticket.canSupport
    ? rows<TicketLink>(
        await tx.execute(sql`
          select k.id, 'issue' as kind, s.id as "targetId", 'ISS-' || lpad(s.number::text, 5, '0') as ref, s.summary as title, s.status,
            i.id as "itemId", i.tag as "itemTag"
          from ticket_links k join issues s on s.id = k.issue_id join items i on i.id = s.item_id where k.ticket_id = ${ticket.id}::uuid
          union all
          select k.id, 'workOrder' as kind, w.id as "targetId", 'WO-' || lpad(w.number::text, 5, '0') as ref, w.title, st.label as status,
            i.id as "itemId", i.tag as "itemTag"
          from ticket_links k join work_orders w on w.id = k.work_order_id join ref_options st on st.id = w.status_id join items i on i.id = w.item_id
          where k.ticket_id = ${ticket.id}::uuid`),
      )
    : [];
  const files = (await ticketFiles(tx, ticket, sql`x.comment_id is null`)).map(({ commentId: _commentId, ...file }) => file);
  return { ticket, files, links, events, conversation: await ticketConversation(tx, actor, ticket) };
}

export type TicketOptions = {
  categories: { id: string; label: string }[];
  priorities: { id: string; label: string; key: string | null }[];
  /** People a ticket can be given to: administrators and technicians. Empty for someone who cannot assign. */
  assignees: { id: string; name: string; role: string }[];
  /** Sites the person may raise a ticket against. For a requester these are their reporting sites only. */
  sites: { id: string; code: string; name: string }[];
  support: boolean;
};

export async function ticketOptions(tx: Tx, actor: Actor): Promise<TicketOptions> {
  const options = rows<{ id: string; field: string; label: string; key: string | null }>(
    await tx.execute(sql`
      select id, field, label, seed_key as key from ref_options
      where field in ('ticket_category', 'priority') and archived_at is null order by field, sort_order, label`),
  );
  const support = actor.role === "administrator" || actor.role === "technician";
  const assignees = support
    ? rows<{ id: string; name: string; role: string }>(await tx.execute(sql`select id, name, role from users where active and role in ('administrator', 'technician') order by name limit 500`))
    : [];
  return {
    categories: options.filter((option) => option.field === "ticket_category").map(({ id, label }) => ({ id, label })),
    priorities: options.filter((option) => option.field === "priority").map(({ id, label, key }) => ({ id, label, key })),
    assignees,
    sites: await visibleLabs(tx, actor),
    support,
  };
}

/**
 * The asset picker for a new ticket: a few matching assets of the sites the person may report against,
 * by tag or name. It returns the tag, the name and the site, and nothing else about the asset.
 */
export async function ticketAssets(tx: Tx, actor: Actor, query: { q?: string; labId?: string }): Promise<{ id: string; tag: string; name: string; lab: string }[]> {
  const sites = (await visibleLabs(tx, actor)).map((lab) => lab.id);
  if (sites.length === 0) return [];
  const typed = (query.q ?? "").trim().slice(0, 80);
  const like = `%${typed.replace(/[\\%_]/g, "\\$&")}%`;
  const one = query.labId && sites.includes(query.labId) ? sql`and i.lab_id = ${query.labId}::uuid` : sql``;
  return rows<{ id: string; tag: string; name: string; lab: string }>(
    await tx.execute(sql`
      select i.id, i.tag, n.name, l.code || ' – ' || l.name as lab
      from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
      where i.lab_id in (${uuids(sites)}) ${one} and i.archived_at is null and i.lifecycle = 'active'
        and (${typed === ""} or i.tag ilike ${like} or n.name ilike ${like})
      order by i.tag limit 20`),
  );
}

/** The open issues and unfinished work orders of an asset, for linking to a ticket about it. Support only. */
export async function linkableWork(tx: Tx, itemId: string): Promise<{ kind: "issue" | "workOrder"; id: string; ref: string; title: string; status: string }[]> {
  return rows<{ kind: "issue" | "workOrder"; id: string; ref: string; title: string; status: string }>(
    await tx.execute(sql`
      select 'issue' as kind, s.id, 'ISS-' || lpad(s.number::text, 5, '0') as ref, s.summary as title, s.status from issues s where s.item_id = ${itemId}::uuid
      union all
      select 'workOrder' as kind, w.id, 'WO-' || lpad(w.number::text, 5, '0') as ref, w.title, st.label as status
      from work_orders w join ref_options st on st.id = w.status_id where w.item_id = ${itemId}::uuid
      order by ref desc limit 100`),
  );
}

export type TicketRef = { id: string; ref: string };

/**
 * The tickets linked to some issues and work orders, by the ID of the issue or work order. Only tickets the
 * person may open are named, and only by their reference: the subject is read on the ticket itself.
 */
export async function ticketsForWork(tx: Tx, actor: Actor, targets: { issueIds?: string[]; workOrderIds?: string[] }): Promise<Record<string, TicketRef[]>> {
  const issueIds = (targets.issueIds ?? []).slice(0, 200);
  const workOrderIds = (targets.workOrderIds ?? []).slice(0, 200);
  if (issueIds.length + workOrderIds.length === 0) return {};
  const sites = await supportSites(tx, actor);
  const which = [issueIds.length ? sql`k.issue_id in (${uuids(issueIds)})` : null, workOrderIds.length ? sql`k.work_order_id in (${uuids(workOrderIds)})` : null].filter((entry): entry is SQL => entry !== null);
  const found = rows<{ target: string; id: string; ref: string }>(
    await tx.execute(sql`
      select coalesce(k.issue_id, k.work_order_id) as target, t.id, 'TKT-' || lpad(t.number::text, 6, '0') as ref
      from ticket_links k join tickets t on t.id = k.ticket_id
      where (${sql.join(which, sql` or `)}) and ${visibleSql(actor, sites)} order by t.number limit 1000`),
  );
  const byTarget: Record<string, TicketRef[]> = {};
  for (const row of found) (byTarget[row.target] ??= []).push({ id: row.id, ref: row.ref });
  return byTarget;
}
