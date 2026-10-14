/**
 * Every change to a ticket.
 *
 * A ticket is the conversation and the triage. Nothing here writes to an asset, an issue, a work order or a
 * stock balance: resolving or closing a ticket leaves every one of them exactly as it was. Linking records
 * that a ticket and a piece of work belong together, and no more.
 */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { isDate } from "@/lib/domain/weeks";
import { visibleLabs } from "../access";
import { notify } from "../attention";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, forbidden, notFound, validation, type Issue as FieldIssue } from "../errors";
import { workspaceMode } from "../local-workspace";
import { getTicket, TICKET_STATUSES, TICKET_TRANSITIONS, type Ticket, type TicketStatus } from "../tickets";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const line = (value: unknown, max: number) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);
/** Longer text keeps its line breaks; only the ends are trimmed. */
const prose = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim().slice(0, max) || null : null);
const idList = (value: unknown) => (Array.isArray(value) && value.every(isUuid) ? [...new Set(value as string[])] : value == null ? [] : null);
const stale = () => conflict("VERSION_CONFLICT", "Someone else changed this ticket. Review the latest version before saving again.");

export const MAX_TICKET_FILES = 5;
const STATUS_WORDS: Record<TicketStatus, string> = { new: "New", triaged: "Triaged", in_progress: "In progress", waiting: "Waiting", resolved: "Resolved", closed: "Closed" };

type Row = { id: string; number: number; status: TicketStatus; version: number; requester_id: string; assignee_id: string | null; lab_id: string | null; item_id: string | null; subject: string };

/**
 * Locks the ticket and checks, against what is true now, that the person may see it. Returns what they may do.
 * `expectedVersion` is checked for changes to the ticket itself; replies and notes pass none.
 */
async function lockTicket(tx: Tx, actor: Actor, id: string, expectedVersion?: number): Promise<{ row: Row; mine: boolean; support: boolean }> {
  const row = rows<Row>(
    await tx.execute(sql`select id, number, status, version, requester_id, assignee_id, lab_id, item_id, subject from tickets where id = ${id}::uuid for update`),
  )[0];
  const mine = row?.requester_id === actor.id;
  let support = false;
  if (row) {
    if (actor.role === "administrator") support = true;
    else if (actor.role === "technician") {
      support = row.assignee_id === actor.id || (row.lab_id !== null && (await visibleLabs(tx, actor)).some((lab) => lab.id === row.lab_id));
    }
  }
  // The same answer whether the ticket is missing or simply not theirs.
  if (!row || (!mine && !support)) throw notFound("That ticket does not exist, or it is not one you can open.");
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw stale();
  return { row, mine, support };
}

const refOf = (row: { number: number }) => `TKT-${String(row.number).padStart(6, "0")}`;
const hrefOf = (id: string) => `/tickets/${id}`;

const event = (tx: Tx, actor: Actor, ticketId: string, kind: string, options: { note?: string | null; detail?: Record<string, unknown>; internal?: boolean } = {}) =>
  tx.execute(sql`
    insert into ticket_events (ticket_id, kind, note, detail, internal, actor_id)
    values (${ticketId}, ${kind}, ${options.note ?? null}, ${options.detail ? JSON.stringify(options.detail) : null}::jsonb, ${options.internal ?? false}, ${actor.id})`);
const audit = (tx: Tx, actor: Actor, action: string, id: string, labId: string | null, detail: Record<string, unknown>) =>
  tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'ticket', ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
/** Moves the ticket up its queues and tells open screens that it changed (the ID only, as for every other record). */
const touch = async (tx: Tx, id: string) => {
  await tx.execute(sql`update tickets set last_activity_at = clock_timestamp() where id = ${id}`);
  await tx.execute(sql`insert into changes (entity, entity_id, lab_id) select 'ticket', id::text, lab_id from tickets where id = ${id}`);
};

/**
 * Tells one person, in the application, and in a shared workspace queues the same words for email.
 * The text given here is always safe for the person it goes to: callers never pass the body of an internal note.
 * One message per event and person, however often the save is retried.
 */
async function tell(tx: Tx, actor: Actor, userId: string | null | undefined, kind: string, title: string, ticketId: string, eventKey: string) {
  if (!userId || userId === actor.id) return;
  await notify(tx, actor, userId, kind, title, hrefOf(ticketId), eventKey);
  if (workspaceMode() !== "cloud") return; // a local workspace neither needs nor attempts email
  await tx.execute(sql`
    insert into email_outbox (user_id, event_key, subject, body, href)
    values (${userId}, ${eventKey}, ${title.slice(0, 200)}, ${`${title}\n\nOpen AssetFlow to read and reply. Replies to this email are not read.`}, ${hrefOf(ticketId)})
    on conflict (user_id, event_key) do nothing`);
}

/** The people who handle a ticket that nobody has been given yet: administrators, and the site's technicians. */
async function supportFor(tx: Tx, labId: string | null): Promise<string[]> {
  return rows<{ id: string }>(
    await tx.execute(sql`
      select u.id from users u where u.active and (u.role = 'administrator'
        or (u.role = 'technician' and ${labId}::uuid is not null and exists (select 1 from lab_assignments a where a.user_id = u.id and a.lab_id = ${labId}::uuid)))
      limit 200`),
  ).map((row) => row.id);
}
const tellSupport = async (tx: Tx, actor: Actor, row: Pick<Row, "id" | "assignee_id" | "lab_id">, kind: string, title: string, eventKey: string) => {
  for (const userId of row.assignee_id ? [row.assignee_id] : await supportFor(tx, row.lab_id)) await tell(tx, actor, userId, kind, title, row.id, eventKey);
};

async function option(tx: Tx, field: string, id: string, path: string, current?: string): Promise<{ id: string; label: string }> {
  const found = rows<{ id: string; field: string; label: string; archived: boolean }>(
    await tx.execute(sql`select id, field, label, archived_at is not null as archived from ref_options where id = ${id}::uuid`),
  )[0];
  if (!found || found.field !== field) throw validation([{ path, message: "Choose from the list." }]);
  if (found.archived && found.id !== current) throw validation([{ path, message: `${found.label} is archived and cannot be chosen.` }]);
  return found;
}

/** Where a ticket is about: the asset's own site when an asset is named, otherwise the site chosen, otherwise nowhere. */
async function placeOf(tx: Tx, actor: Actor, itemId: string | null, labId: string | null): Promise<{ itemId: string | null; labId: string | null }> {
  if (!itemId && !labId) return { itemId: null, labId: null };
  const sites = (await visibleLabs(tx, actor)).map((lab) => lab.id);
  if (itemId) {
    const item = rows<{ lab_id: string }>(await tx.execute(sql`select lab_id from items where id = ${itemId}::uuid`))[0];
    // An asset the person may not report against is refused in the same words as one that does not exist.
    if (!item || !sites.includes(item.lab_id)) throw validation([{ path: "itemId", message: "Choose an asset from the list." }]);
    return { itemId, labId: item.lab_id };
  }
  if (!sites.includes(labId!)) throw validation([{ path: "labId", message: "Choose a site from the list." }]);
  return { itemId: null, labId };
}

/** Attaches files the person has just uploaded for a ticket. A file is used once, by the person who sent it. */
async function attach(tx: Tx, actor: Actor, ticketId: string, commentId: string | null, fileIds: string[], internal: boolean) {
  if (fileIds.length === 0) return;
  const found = rows<{ id: string }>(
    await tx.execute(sql`
      select f.id from files f
      where f.id in (${sql.join(fileIds.map((id) => sql`${id}::uuid`), sql`, `)}) and f.purpose = 'ticket' and f.created_by = ${actor.id}
        and not exists (select 1 from ticket_attachments x where x.file_id = f.id)`),
  );
  if (found.length !== fileIds.length) throw validation([{ path: "fileIds", message: "One of the files could not be attached. Remove it and choose it again." }]);
  for (const fileId of fileIds) {
    await tx.execute(sql`insert into ticket_attachments (ticket_id, comment_id, file_id, internal, added_by) values (${ticketId}, ${commentId}, ${fileId}, ${internal}, ${actor.id})`);
  }
}

const result = async (tx: Tx, actor: Actor, id: string): Promise<{ ticket: Ticket }> => ({ ticket: await getTicket(tx, actor, id) });

// ---- ticket.create ----------------------------------------------------------

export type TicketCreateInput = { subject: string; description: string; categoryId: string; priorityId: string | null; labId: string | null; itemId: string | null; contactName: string | null; fileIds: string[] };

export function parseTicketCreate(payload: unknown): TicketCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const subject = line(source.subject, 200);
  const description = prose(source.description, 8000);
  const files = idList(source.fileIds);
  if (!subject) issues.push({ path: "subject", message: "Say in a few words what you need." });
  if (!description) issues.push({ path: "description", message: "Describe the problem or the request." });
  if (!isUuid(source.categoryId)) issues.push({ path: "categoryId", message: "Choose a category." });
  if (source.priorityId != null && source.priorityId !== "" && !isUuid(source.priorityId)) issues.push({ path: "priorityId", message: "Choose a priority from the list." });
  if (source.labId != null && source.labId !== "" && !isUuid(source.labId)) issues.push({ path: "labId", message: "Choose a site from the list." });
  if (source.itemId != null && source.itemId !== "" && !isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose an asset from the list." });
  if (!files || files.length > MAX_TICKET_FILES) issues.push({ path: "fileIds", message: `Attach up to ${MAX_TICKET_FILES} files.` });
  if (issues.length) throw validation(issues);
  return {
    subject: subject!, description: description!, categoryId: source.categoryId as string,
    priorityId: isUuid(source.priorityId) ? source.priorityId : null, labId: isUuid(source.labId) ? source.labId : null,
    itemId: isUuid(source.itemId) ? source.itemId : null, contactName: line(source.contactName, 120), fileIds: files!,
  };
}

export async function runTicketCreate(tx: Tx, actor: Actor, input: TicketCreateInput) {
  await option(tx, "ticket_category", input.categoryId, "categoryId");
  // Medium unless the person says otherwise.
  const priorityId = input.priorityId
    ? (await option(tx, "priority", input.priorityId, "priorityId")).id
    : rows<{ id: string }>(await tx.execute(sql`select id from ref_options where seed_key = 'priority.medium'`))[0]?.id;
  if (!priorityId) throw validation([{ path: "priorityId", message: "Choose a priority." }]);
  const place = await placeOf(tx, actor, input.itemId, input.labId);
  const created = rows<{ id: string; number: number }>(
    await tx.execute(sql`
      insert into tickets (subject, description, requester_id, contact_name, category_id, priority_id, lab_id, item_id)
      values (${input.subject}, ${input.description}, ${actor.id}, ${input.contactName}, ${input.categoryId}, ${priorityId}, ${place.labId}, ${place.itemId})
      returning id, number`),
  )[0]!;
  await attach(tx, actor, created.id, null, input.fileIds, false);
  await event(tx, actor, created.id, "created", { detail: { files: input.fileIds.length } });
  await touch(tx, created.id);
  await audit(tx, actor, "ticket.create", created.id, place.labId, { ref: refOf(created), itemId: place.itemId });
  await tellSupport(tx, actor, { id: created.id, assignee_id: null, lab_id: place.labId }, "ticket.new", `New ticket ${refOf(created)}: ${input.subject}`, `ticket:${created.id}:created`);
  return result(tx, actor, created.id);
}

// ---- ticket.update: category, priority, due date, site and asset ------------

export type TicketUpdateInput = { id: string; expectedVersion: number; categoryId: string; priorityId: string; dueDate: string | null; labId: string | null; itemId: string | null };

function parseRef(source: Record<string, unknown>, issues: FieldIssue[]) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That ticket no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
}

export function parseTicketUpdate(payload: unknown): TicketUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  if (!isUuid(source.categoryId)) issues.push({ path: "categoryId", message: "Choose a category." });
  if (!isUuid(source.priorityId)) issues.push({ path: "priorityId", message: "Choose a priority." });
  if (source.dueDate != null && source.dueDate !== "" && !isDate(source.dueDate)) issues.push({ path: "dueDate", message: "Enter a date." });
  if (source.labId != null && source.labId !== "" && !isUuid(source.labId)) issues.push({ path: "labId", message: "Choose a site from the list." });
  if (source.itemId != null && source.itemId !== "" && !isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose an asset from the list." });
  if (issues.length) throw validation(issues);
  return {
    id: source.id as string, expectedVersion: source.expectedVersion as number, categoryId: source.categoryId as string, priorityId: source.priorityId as string,
    dueDate: isDate(source.dueDate) ? source.dueDate : null, labId: isUuid(source.labId) ? source.labId : null, itemId: isUuid(source.itemId) ? source.itemId : null,
  };
}

const supportOnly = () => forbidden("Only the staff handling this ticket can change that.");

export async function runTicketUpdate(tx: Tx, actor: Actor, input: TicketUpdateInput) {
  const { row, support } = await lockTicket(tx, actor, input.id, input.expectedVersion);
  if (!support) throw supportOnly();
  if (row.status === "closed") throw conflict("TICKET_CLOSED", "This ticket is closed. Reopen it before changing it.");
  const before = rows<{ category_id: string; priority_id: string; due_date: string | null }>(
    await tx.execute(sql`select category_id, priority_id, due_date::text as due_date from tickets where id = ${row.id}`),
  )[0]!;
  const category = await option(tx, "ticket_category", input.categoryId, "categoryId", before.category_id);
  const priority = await option(tx, "priority", input.priorityId, "priorityId", before.priority_id);
  // The site and the asset are only looked up again when they are being changed, so an unrelated edit is never refused for them.
  const moved = input.itemId !== row.item_id || (!input.itemId && input.labId !== row.lab_id);
  const place = moved ? await placeOf(tx, actor, input.itemId, input.labId) : { itemId: row.item_id, labId: row.lab_id };
  await tx.execute(sql`
    update tickets set category_id = ${category.id}, priority_id = ${priority.id}, due_date = ${input.dueDate}::date, lab_id = ${place.labId}, item_id = ${place.itemId}
    where id = ${row.id}`);
  const changed: Record<string, unknown> = {};
  if (before.category_id !== category.id) changed.category = category.label;
  if (before.priority_id !== priority.id) changed.priority = priority.label;
  if (before.due_date !== input.dueDate) changed.dueDate = input.dueDate ?? "none";
  if (moved) changed.moved = true;
  if (Object.keys(changed).length) {
    await event(tx, actor, row.id, "updated", { detail: changed });
    await touch(tx, row.id);
    await audit(tx, actor, "ticket.update", row.id, place.labId, changed);
  }
  return result(tx, actor, row.id);
}

// ---- ticket.assign ----------------------------------------------------------

export type TicketAssignInput = { id: string; expectedVersion: number; assigneeId: string | null };
export function parseTicketAssign(payload: unknown): TicketAssignInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  if (source.assigneeId != null && source.assigneeId !== "" && !isUuid(source.assigneeId)) issues.push({ path: "assigneeId", message: "Choose a person from the list." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, assigneeId: isUuid(source.assigneeId) ? source.assigneeId : null };
}

export async function runTicketAssign(tx: Tx, actor: Actor, input: TicketAssignInput) {
  const { row, support } = await lockTicket(tx, actor, input.id, input.expectedVersion);
  if (!support) throw supportOnly();
  if (row.status === "closed") throw conflict("TICKET_CLOSED", "This ticket is closed. Reopen it before giving it to someone.");
  let name: string | null = null;
  if (input.assigneeId) {
    const person = rows<{ name: string }>(await tx.execute(sql`select name from users where id = ${input.assigneeId}::uuid and active and role in ('administrator', 'technician')`))[0];
    if (!person) throw validation([{ path: "assigneeId", message: "Choose an administrator or a technician." }]);
    name = person.name;
  } else if (row.status === "in_progress") {
    throw conflict("NEEDS_ASSIGNEE", "A ticket that is in progress has someone handling it. Give it to another person, or set it to Waiting first.", [{ path: "assigneeId", message: "Choose who is handling it." }]);
  }
  if (input.assigneeId === row.assignee_id) return result(tx, actor, row.id);
  await tx.execute(sql`update tickets set assignee_id = ${input.assigneeId} where id = ${row.id}`);
  await event(tx, actor, row.id, input.assigneeId ? "assigned" : "unassigned", { detail: name ? { to: name } : undefined });
  await touch(tx, row.id);
  await audit(tx, actor, "ticket.assign", row.id, row.lab_id, { assigneeId: input.assigneeId });
  await tell(tx, actor, input.assigneeId, "ticket.assigned", `${refOf(row)} was given to you: ${row.subject}`, row.id, `ticket:${row.id}:assigned:${row.version}`);
  return result(tx, actor, row.id);
}

// ---- ticket.transition: triage, start, wait, resolve ------------------------

export type TicketTransitionInput = { id: string; expectedVersion: number; to: TicketStatus; note: string | null };
export function parseTicketTransition(payload: unknown): TicketTransitionInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  if (!(TICKET_STATUSES as readonly unknown[]).includes(source.to)) issues.push({ path: "to", message: "Choose the next status." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, to: source.to as TicketStatus, note: prose(source.note, 2000) };
}

export async function runTicketTransition(tx: Tx, actor: Actor, input: TicketTransitionInput) {
  const { row, support } = await lockTicket(tx, actor, input.id, input.expectedVersion);
  if (!support) throw supportOnly();
  if (!TICKET_TRANSITIONS[row.status].includes(input.to)) {
    throw conflict("BAD_TRANSITION", `A ticket that is ${STATUS_WORDS[row.status]} cannot be set to ${STATUS_WORDS[input.to]}.`, [{ path: "to", message: "Choose one of the steps offered." }]);
  }
  if (input.to === "in_progress" && !row.assignee_id) {
    throw conflict("NEEDS_ASSIGNEE", "Give the ticket to someone before work starts.", [{ path: "assigneeId", message: "Choose who is handling it." }]);
  }
  if (input.to === "waiting" && !input.note) throw validation([{ path: "note", message: "Say what the ticket is waiting for. The requester sees this." }]);
  if (input.to === "resolved" && !input.note) throw validation([{ path: "note", message: "Say what was done. The requester sees this and confirms it." }]);
  await tx.execute(sql`
    update tickets set status = ${input.to},
      waiting_reason = ${input.to === "waiting" ? input.note : null},
      resolution = ${input.to === "resolved" ? input.note : sql`resolution`},
      resolved_at = ${input.to === "resolved" ? sql`now()` : sql`resolved_at`}
    where id = ${row.id}`);
  await event(tx, actor, row.id, "status", { note: input.note, detail: { from: row.status, to: input.to } });
  await touch(tx, row.id);
  await audit(tx, actor, "ticket.transition", row.id, row.lab_id, { from: row.status, to: input.to });
  // The requester hears about the two steps that ask something of them or tell them it is done.
  if (input.to === "waiting") await tell(tx, actor, row.requester_id, "ticket.waiting", `${refOf(row)} is waiting: ${input.note!.slice(0, 160)}`, row.id, `ticket:${row.id}:waiting:${row.version}`);
  if (input.to === "resolved") await tell(tx, actor, row.requester_id, "ticket.resolved", `${refOf(row)} was resolved. Check it and confirm, or reopen it.`, row.id, `ticket:${row.id}:resolved:${row.version}`);
  return result(tx, actor, row.id);
}

// ---- ticket.close / ticket.reopen -------------------------------------------

export type TicketEndInput = { id: string; expectedVersion: number; reason: string | null };
export function parseTicketEnd(payload: unknown): TicketEndInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseRef(source, issues);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, reason: prose(source.reason, 1000) };
}

/**
 * The requester confirms a resolved ticket and it closes. An administrator may close any ticket, and says why
 * (a duplicate, a withdrawn request). Nothing closes by itself after a time.
 */
export async function runTicketClose(tx: Tx, actor: Actor, input: TicketEndInput) {
  const { row, mine } = await lockTicket(tx, actor, input.id, input.expectedVersion);
  if (row.status === "closed") throw conflict("TICKET_CLOSED", "This ticket is already closed.");
  const confirming = mine && row.status === "resolved";
  if (!confirming) {
    if (actor.role !== "administrator") {
      throw mine
        ? conflict("NOT_RESOLVED", "A ticket is confirmed once it has been resolved. To withdraw it, say so in a reply and an administrator will close it.")
        : forbidden("Only the requester can confirm a ticket, and only an administrator can close one for another reason.");
    }
    if (!input.reason) throw validation([{ path: "reason", message: "Say why it is being closed, for example Duplicate or Withdrawn." }]);
  }
  await tx.execute(sql`update tickets set status = 'closed', closed_at = now(), closed_reason = ${confirming ? null : input.reason}, waiting_reason = null where id = ${row.id}`);
  await event(tx, actor, row.id, confirming ? "confirmed" : "closed", { note: input.reason, detail: { from: row.status } });
  await touch(tx, row.id);
  await audit(tx, actor, "ticket.close", row.id, row.lab_id, { from: row.status, confirmed: confirming, reason: input.reason });
  const title = confirming ? `${refOf(row)} was confirmed and closed.` : `${refOf(row)} was closed: ${(input.reason ?? "").slice(0, 160)}`;
  if (confirming) await tellSupport(tx, actor, row, "ticket.closed", title, `ticket:${row.id}:closed:${row.version}`);
  else await tell(tx, actor, row.requester_id, "ticket.closed", title, row.id, `ticket:${row.id}:closed:${row.version}`);
  return result(tx, actor, row.id);
}

/** Back to Triaged, with the reason. Everything that happened before stays in the history. */
export async function runTicketReopen(tx: Tx, actor: Actor, input: TicketEndInput) {
  const { row, mine } = await lockTicket(tx, actor, input.id, input.expectedVersion);
  if (!mine && actor.role !== "administrator") throw forbidden("Only the requester or an administrator can reopen a ticket.");
  if (row.status !== "resolved" && row.status !== "closed") throw conflict("NOT_FINISHED", "Only a resolved or closed ticket can be reopened.");
  if (!input.reason) throw validation([{ path: "reason", message: "Say why it needs to be looked at again." }]);
  await tx.execute(sql`update tickets set status = 'triaged', resolved_at = null, closed_at = null, closed_reason = null, waiting_reason = null where id = ${row.id}`);
  await event(tx, actor, row.id, "reopened", { note: input.reason, detail: { from: row.status } });
  await touch(tx, row.id);
  await audit(tx, actor, "ticket.reopen", row.id, row.lab_id, { from: row.status });
  await tellSupport(tx, actor, row, "ticket.reopened", `${refOf(row)} was reopened: ${input.reason.slice(0, 160)}`, `ticket:${row.id}:reopened:${row.version}`);
  return result(tx, actor, row.id);
}

// ---- ticket.comment: a reply to the requester, or an internal note ----------

export type TicketCommentInput = { ticketId: string; body: string; internal: boolean; fileIds: string[] };
export function parseTicketComment(payload: unknown): TicketCommentInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const body = prose(source.body, 8000);
  const files = idList(source.fileIds);
  if (!isUuid(source.ticketId)) issues.push({ path: "ticketId", message: "That ticket no longer exists." });
  if (!body) issues.push({ path: "body", message: "Write the message." });
  if (!files || files.length > MAX_TICKET_FILES) issues.push({ path: "fileIds", message: `Attach up to ${MAX_TICKET_FILES} files.` });
  if (issues.length) throw validation(issues);
  return { ticketId: source.ticketId as string, body: body!, internal: source.internal === true, fileIds: files! };
}

/**
 * Adds to the conversation. It carries no version: two people may write at once and both messages are kept.
 * Access is checked again now, not as it was when the page was opened. A message never changes the status.
 */
export async function runTicketComment(tx: Tx, actor: Actor, input: TicketCommentInput) {
  const { row, support } = await lockTicket(tx, actor, input.ticketId);
  if (input.internal && !support) throw forbidden("Internal notes are written by the staff handling the ticket.");
  if (row.status === "closed") throw conflict("TICKET_CLOSED", "This ticket is closed. Reopen it to add to it.");
  const created = rows<{ id: string }>(
    await tx.execute(sql`insert into ticket_comments (ticket_id, author_id, body, internal) values (${row.id}, ${actor.id}, ${input.body}, ${input.internal}) returning id`),
  )[0]!;
  await attach(tx, actor, row.id, created.id, input.fileIds, input.internal);
  await event(tx, actor, row.id, input.internal ? "noted" : "replied", { internal: input.internal, detail: { files: input.fileIds.length } });
  await touch(tx, row.id);
  // A note stays among support: no message to the requester mentions it, in the application or by email.
  if (!input.internal) {
    const key = `ticket:${row.id}:reply:${created.id}`;
    if (support && row.requester_id !== actor.id) await tell(tx, actor, row.requester_id, "ticket.reply", `New reply on ${refOf(row)}: ${row.subject}`, row.id, key);
    else await tellSupport(tx, actor, row, "ticket.reply", `The requester replied on ${refOf(row)}: ${row.subject}`, key);
  }
  return { ...(await result(tx, actor, row.id)), commentId: created.id };
}

// ---- ticket.link: an issue or a work order that belongs with the ticket -----

export type TicketLinkInput = { ticketId: string; issueId: string | null; workOrderId: string | null };
export function parseTicketLink(payload: unknown): TicketLinkInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  if (!isUuid(source.ticketId)) issues.push({ path: "ticketId", message: "That ticket no longer exists." });
  const issueId = isUuid(source.issueId) ? source.issueId : null;
  const workOrderId = isUuid(source.workOrderId) ? source.workOrderId : null;
  if ((issueId === null) === (workOrderId === null)) issues.push({ path: "target", message: "Choose one issue or one work order." });
  if (issues.length) throw validation(issues);
  return { ticketId: source.ticketId as string, issueId, workOrderId };
}

/** Records the connection. The issue or work order itself is not touched: its own screen is where it changes. */
export async function runTicketLink(tx: Tx, actor: Actor, input: TicketLinkInput) {
  const { row, support } = await lockTicket(tx, actor, input.ticketId);
  if (!support) throw supportOnly();
  const target = rows<{ lab_id: string; ref: string }>(
    await tx.execute(
      input.issueId
        ? sql`select i.lab_id, 'ISS-' || lpad(s.number::text, 5, '0') as ref from issues s join items i on i.id = s.item_id where s.id = ${input.issueId}::uuid`
        : sql`select i.lab_id, 'WO-' || lpad(w.number::text, 5, '0') as ref from work_orders w join items i on i.id = w.item_id where w.id = ${input.workOrderId}::uuid`,
    ),
  )[0];
  // Only work in a site the person may see can be linked, and the refusal does not say which of the two failed.
  if (!target || !(await visibleLabs(tx, actor)).some((lab) => lab.id === target.lab_id)) throw validation([{ path: "target", message: "Choose an issue or a work order from the list." }]);
  const added = await tx.execute(sql`
    insert into ticket_links (ticket_id, issue_id, work_order_id, added_by) values (${row.id}, ${input.issueId}, ${input.workOrderId}, ${actor.id})
    on conflict do nothing returning id`);
  if (added.rows.length) {
    await event(tx, actor, row.id, "linked", { detail: { ref: target.ref, kind: input.issueId ? "issue" : "workOrder" } });
    await touch(tx, row.id);
    await audit(tx, actor, "ticket.link", row.id, row.lab_id, { issueId: input.issueId, workOrderId: input.workOrderId });
  }
  return result(tx, actor, row.id);
}
