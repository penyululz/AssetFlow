/**
 * Tickets: the lifecycle, who may see and do what, and what a ticket must never change.
 * A refusal is tested as carefully as a success.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { attention, listNotifications } from "@/lib/server/attention";
import type { Actor } from "@/lib/server/auth";
import { changesSince } from "@/lib/server/changes";
import { AppError } from "@/lib/server/errors";
import { fileBytes, requireFileRead, storeFile, useFileStore, type FileStore } from "@/lib/server/files";
import { homeSummary } from "@/lib/server/home";
import { listInventory } from "@/lib/server/inventory";
import { listReference, type RefOption } from "@/lib/server/reference";
import { deliverOutbox, MAX_EMAIL_ATTEMPTS, type EmailMessage } from "@/lib/server/email";
import { getTicket, listTickets, ticketAssets, ticketCounts, ticketDetail, ticketOptions, ticketsForWork, type Ticket } from "@/lib/server/tickets";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type T = { ticket: Ticket };
type One = { item: { id: string; tag: string; version: number; quantity: number } };

let t: TestDb;
let labA: string;
let labB: string;
let options: RefOption[];
let techA: Actor;
let techB: Actor;
let alice: Actor;
let bob: Actor;
let approver: Actor;
const opt = (key: string) => options.find((option) => option.seedKey === key)!.id;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

beforeAll(async () => {
  t = await openTestDb("lr3_tickets");
  labA = (await addLab(t, "North Depot")).lab.id;
  labB = (await addLab(t, "South Workshop")).lab.id;
  options = await listReference(t.db, t.admin, {});
  techA = await addUser(t, "technician", "Tara Tech", [labA]);
  techB = await addUser(t, "technician", "Tomas Tech", [labB]);
  alice = await addUser(t, "requester", "Alice Asker", [labA]);
  bob = await addUser(t, "requester", "Bob Asker");
  approver = await addUser(t, "approver", "Ana Approver");
});
afterAll(async () => t.close());

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const raise = (actor: Actor, extra: Record<string, unknown> = {}) =>
  mutate<T>(t.db, actor, "ticket.create", { subject: "Printer will not print", description: "It shows a paper jam but there is none.", categoryId: opt("ticket_category.hardware"), ...extra });
const step = (actor: Actor, ticket: Ticket, to: string, note?: string) => mutate<T>(t.db, actor, "ticket.transition", { id: ticket.id, expectedVersion: ticket.version, to, note });
const asset = (labId: string, name: string, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...extra });
const kinds = async (id: string, actor: Actor = t.admin) => (await ticketDetail(t.db, actor, id)).events.map((entry) => entry.kind);

describe("a ticket from start to finish", () => {
  test("a general ticket needs no site and no asset, gets a reference, and starts as New at Medium priority", async () => {
    const made = await raise(bob);
    expect(made.ticket.ref).toMatch(/^TKT-\d{6}$/);
    expect(made.ticket).toMatchObject({ status: "new", priorityKey: "priority.medium", labId: null, itemId: null, requester: "Bob Asker", mine: true, canSupport: false });
  });

  test("triage, assign, work, wait, resume, resolve, confirm: each step is recorded and the requester closes it", async () => {
    const made = await raise(alice, { labId: labA });
    let ticket = (await step(techA, (await getTicket(t.db, techA, made.ticket.id)), "triaged")).ticket;

    const early = await failure(step(techA, ticket, "in_progress"));
    expect(early.code).toBe("NEEDS_ASSIGNEE");

    ticket = (await mutate<T>(t.db, techA, "ticket.assign", { id: ticket.id, expectedVersion: ticket.version, assigneeId: techA.id })).ticket;
    ticket = (await step(techA, ticket, "in_progress")).ticket;

    expect((await failure(step(techA, ticket, "waiting"))).issues[0]?.path).toBe("note");
    ticket = (await step(techA, ticket, "waiting", "A new fuser is on order.")).ticket;
    expect(ticket.waitingReason).toBe("A new fuser is on order.");
    ticket = (await step(techA, ticket, "in_progress")).ticket;
    expect(ticket.waitingReason).toBeNull();

    expect((await failure(step(techA, ticket, "resolved"))).issues[0]?.path).toBe("note");
    ticket = (await step(techA, ticket, "resolved", "Fuser replaced and a test page printed.")).ticket;
    expect(ticket).toMatchObject({ status: "resolved", resolution: "Fuser replaced and a test page printed." });

    // Support cannot confirm on the requester's behalf.
    expect((await failure(mutate(t.db, techA, "ticket.close", { id: ticket.id, expectedVersion: ticket.version }))).status).toBe(403);
    const mine = await getTicket(t.db, alice, ticket.id);
    const closed = (await mutate<T>(t.db, alice, "ticket.close", { id: mine.id, expectedVersion: mine.version })).ticket;
    expect(closed.status).toBe("closed");
    expect(await kinds(ticket.id)).toEqual(["created", "status", "assigned", "status", "status", "status", "status", "confirmed"]);
  });

  test("steps that are not offered are refused, and a stale page is told so", async () => {
    const made = (await raise(alice, { labId: labA })).ticket;
    const staff = await getTicket(t.db, techA, made.id);
    expect((await failure(step(techA, staff, "resolved", "Done"))).code).toBe("BAD_TRANSITION");
    await step(techA, staff, "triaged");
    expect((await failure(step(techA, staff, "triaged"))).code).toBe("VERSION_CONFLICT");
  });

  test("reopening needs a reason, returns the ticket to Triaged and keeps everything that happened", async () => {
    let ticket = (await raise(alice, { labId: labA })).ticket;
    ticket = (await step(t.admin, await getTicket(t.db, t.admin, ticket.id), "triaged")).ticket;
    ticket = (await mutate<T>(t.db, t.admin, "ticket.assign", { id: ticket.id, expectedVersion: ticket.version, assigneeId: techA.id })).ticket;
    ticket = (await step(t.admin, ticket, "in_progress")).ticket;
    ticket = (await step(t.admin, ticket, "resolved", "Restarted the spooler.")).ticket;
    const mine = await getTicket(t.db, alice, ticket.id);
    expect((await failure(mutate(t.db, alice, "ticket.reopen", { id: mine.id, expectedVersion: mine.version }))).issues[0]?.path).toBe("reason");
    const again = (await mutate<T>(t.db, alice, "ticket.reopen", { id: mine.id, expectedVersion: mine.version, reason: "It stopped again an hour later." })).ticket;
    expect(again).toMatchObject({ status: "triaged", resolution: "Restarted the spooler." });
    const history = await kinds(ticket.id);
    expect(history.at(-1)).toBe("reopened");
    expect(history.filter((kind) => kind === "status")).toHaveLength(3);
  });

  test("an administrator closes any ticket with a reason; without one it is refused; nobody else may", async () => {
    const made = (await raise(bob)).ticket;
    const seen = await getTicket(t.db, t.admin, made.id);
    expect((await failure(mutate(t.db, t.admin, "ticket.close", { id: seen.id, expectedVersion: seen.version }))).issues[0]?.path).toBe("reason");
    expect((await failure(mutate(t.db, bob, "ticket.close", { id: made.id, expectedVersion: made.version }))).code).toBe("NOT_RESOLVED");
    const closed = (await mutate<T>(t.db, t.admin, "ticket.close", { id: seen.id, expectedVersion: seen.version, reason: "Duplicate of an earlier request." })).ticket;
    expect(closed).toMatchObject({ status: "closed", closedReason: "Duplicate of an earlier request." });
    expect((await failure(mutate(t.db, bob, "ticket.comment", { ticketId: made.id, body: "Hello?" }))).code).toBe("TICKET_CLOSED");
  });

  test("the same save sent twice makes one ticket and one comment", async () => {
    const requestId = randomUUID();
    const first = await mutate<T>(t.db, bob, "ticket.create", { subject: "Once only", description: "Sent twice.", categoryId: opt("ticket_category.other") }, requestId);
    const second = await mutate<T>(t.db, bob, "ticket.create", { subject: "Once only", description: "Sent twice.", categoryId: opt("ticket_category.other") }, requestId);
    expect(second.ticket.id).toBe(first.ticket.id);
    const reply = randomUUID();
    await mutate(t.db, bob, "ticket.comment", { ticketId: first.ticket.id, body: "Any news?" }, reply);
    await mutate(t.db, bob, "ticket.comment", { ticketId: first.ticket.id, body: "Any news?" }, reply);
    expect((await ticketDetail(t.db, bob, first.ticket.id)).conversation.comments).toHaveLength(1);
  });

  test("a reply or a note does not change the status or make someone else's edit look out of date", async () => {
    const made = (await raise(alice, { labId: labA })).ticket;
    const staff = await getTicket(t.db, techA, made.id);
    await mutate(t.db, alice, "ticket.comment", { ticketId: made.id, body: "It is the one by the window." });
    await mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "Check the tray sensor first.", internal: true });
    const after = await getTicket(t.db, techA, made.id);
    expect(after).toMatchObject({ status: "new", version: staff.version });
    expect((await step(techA, staff, "triaged")).ticket.status).toBe("triaged");
  });
});

describe("who may see and do what", () => {
  test("a requester sees only their own tickets: not in a list, a count, a search or by ID", async () => {
    const hers = (await raise(alice, { labId: labA, subject: "Alice only subject" })).ticket;
    const list = await listTickets(t.db, bob, { view: "all" });
    expect(list.tickets.every((ticket) => ticket.requesterId === bob.id)).toBe(true);
    expect((await listTickets(t.db, bob, { q: "Alice only" })).total).toBe(0);
    expect((await listTickets(t.db, bob, { q: hers.ref })).total).toBe(0);
    expect((await ticketCounts(t.db, bob)).all).toBe(list.total);
    const refused = await failure(getTicket(t.db, bob, hers.id));
    expect(refused.status).toBe(404);
    // The same answer as for a ticket that does not exist at all.
    expect(refused.message).toBe((await failure(getTicket(t.db, bob, randomUUID()))).message);
    expect((await failure(mutate(t.db, bob, "ticket.comment", { ticketId: hers.id, body: "Me too" }))).status).toBe(404);
  });

  test("internal notes, their files and their events never reach the requester, in the ticket or in a notification", async () => {
    const made = (await raise(alice, { labId: labA })).ticket;
    const secret = await storeFile(t.db, techA, { name: "inside.png", bytes: PNG, purpose: "ticket" });
    await mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "Probably user error, check quietly.", internal: true, fileIds: [secret.id] });
    await mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "We are looking into it." });

    const forStaff = await ticketDetail(t.db, techA, made.id);
    expect(forStaff.conversation.comments.map((entry) => entry.internal)).toEqual([true, false]);
    const forAlice = await ticketDetail(t.db, alice, made.id);
    expect(forAlice.conversation.comments.map((entry) => entry.body)).toEqual(["We are looking into it."]);
    expect(forAlice.events.some((entry) => entry.kind === "noted" || entry.internal)).toBe(false);
    expect(JSON.stringify(forAlice)).not.toContain("user error");
    expect((await failure(requireFileRead(t.db, alice, secret.id))).status).toBe(404);
    await expect(requireFileRead(t.db, techA, secret.id)).resolves.toMatchObject({ id: secret.id });
    const messages = (await listNotifications(t.db, alice)).notifications.map((entry) => entry.title).join(" | ");
    expect(messages).toContain("New reply");
    expect(messages).not.toContain("user error");
    expect((await failure(mutate(t.db, alice, "ticket.comment", { ticketId: made.id, body: "note", internal: true }))).status).toBe(403);
  });

  test("a requester's own file is theirs to attach once; another person's file, or a file of another kind, is refused", async () => {
    const mine = await storeFile(t.db, alice, { name: "photo.png", bytes: PNG, purpose: "ticket" });
    const made = (await raise(alice, { labId: labA, fileIds: [mine.id] })).ticket;
    expect((await ticketDetail(t.db, alice, made.id)).files.map((file) => file.fileId)).toEqual([mine.id]);
    expect((await failure(mutate(t.db, alice, "ticket.comment", { ticketId: made.id, body: "again", fileIds: [mine.id] }))).issues[0]?.path).toBe("fileIds");
    const bobs = await storeFile(t.db, bob, { name: "bob.png", bytes: PNG, purpose: "ticket" });
    expect((await failure(mutate(t.db, alice, "ticket.comment", { ticketId: made.id, body: "his", fileIds: [bobs.id] }))).issues[0]?.path).toBe("fileIds");
    expect((await failure(requireFileRead(t.db, bob, mine.id))).status).toBe(404);
    const six = Array.from({ length: 6 }, () => randomUUID());
    expect((await failure(raise(alice, { fileIds: six }))).issues[0]?.path).toBe("fileIds");
  });

  test("a technician handles tickets of their sites and tickets given to them, and no others", async () => {
    const inA = (await raise(alice, { labId: labA })).ticket;
    const general = (await raise(bob)).ticket;
    expect((await getTicket(t.db, techA, inA.id)).canSupport).toBe(true);
    expect((await failure(getTicket(t.db, techB, inA.id))).status).toBe(404);
    expect((await failure(getTicket(t.db, techA, general.id))).status).toBe(404);
    expect((await listTickets(t.db, techB, { view: "open" })).tickets.some((ticket) => ticket.id === inA.id)).toBe(false);

    const seen = await getTicket(t.db, t.admin, general.id);
    await mutate(t.db, t.admin, "ticket.assign", { id: seen.id, expectedVersion: seen.version, assigneeId: techB.id });
    expect((await getTicket(t.db, techB, general.id)).canSupport).toBe(true);
    expect((await listTickets(t.db, techB, { view: "assigned" })).tickets.map((ticket) => ticket.id)).toContain(general.id);
    expect((await listNotifications(t.db, techB)).notifications.some((entry) => entry.kind === "ticket.assigned")).toBe(true);

    // Taken away again: the access goes with it, at once.
    const now = await getTicket(t.db, t.admin, general.id);
    await mutate(t.db, t.admin, "ticket.assign", { id: now.id, expectedVersion: now.version, assigneeId: null });
    expect((await failure(getTicket(t.db, techB, general.id))).status).toBe(404);
    expect((await failure(mutate(t.db, t.admin, "ticket.assign", { id: now.id, expectedVersion: now.version + 1, assigneeId: alice.id }))).issues[0]?.path).toBe("assigneeId");
  });

  test("a requester cannot triage, assign, edit or link, even on their own ticket", async () => {
    const made = (await raise(alice, { labId: labA })).ticket;
    expect((await failure(step(alice, made, "triaged"))).status).toBe(403);
    expect((await failure(mutate(t.db, alice, "ticket.assign", { id: made.id, expectedVersion: made.version, assigneeId: techA.id }))).status).toBe(403);
    expect((await failure(mutate(t.db, alice, "ticket.update", { id: made.id, expectedVersion: made.version, categoryId: made.categoryId, priorityId: opt("priority.critical") }))).status).toBe(403);
    expect((await failure(mutate(t.db, alice, "ticket.link", { ticketId: made.id, issueId: randomUUID() }))).status).toBe(403);
  });

  test("an approver uses ticketing as a requester and keeps what they could already see", async () => {
    const made = (await raise(approver)).ticket;
    expect(made).toMatchObject({ mine: true, canSupport: false });
    expect((await failure(getTicket(t.db, approver, (await raise(bob)).ticket.id))).status).toBe(404);
    expect((await ticketCounts(t.db, approver)).support).toBe(false);
    await asset(labA, "Approver can still see this");
    expect((await listInventory(t.db, approver, {})).total).toBeGreaterThan(0);
    expect((await homeSummary(t.db, approver)).labs.map((lab) => lab.id).sort()).toEqual([labA, labB].sort());
  });

  test("a requester's account reads no inventory and can make no change outside its tickets", async () => {
    await asset(labA, "Hidden from requesters");
    const summary = await homeSummary(t.db, alice);
    expect(summary).toMatchObject({ canAddItems: false, addItemBlock: "requester", recentItems: [], activity: [] });
    expect(summary.stats).toMatchObject({ equipment: 0, tools: 0, supplies: 0 });
    // Only its reporting sites are named; a requester with none is offered none.
    expect(summary.labs.map((lab) => lab.id)).toEqual([labA]);
    expect((await homeSummary(t.db, bob)).labs).toEqual([]);
    for (const [action, payload] of [
      ["item.create", { labId: labA, kind: "equipment", name: "Sneaky", tracking: "individual" }],
      ["lab.create", { name: "Mine" }],
      ["user.create", { name: "X", login: "x@assets.local", role: "administrator", temporaryPassword: "a long enough password" }],
      ["settings.update", {}],
    ] as const) {
      const refused = await failure(mutate(t.db, alice, action, payload));
      expect([refused.status, refused.code], action).toEqual([403, "REQUESTER"]);
    }
    expect((await attention(t.db, alice)).every((entry) => entry.key.startsWith("tickets_"))).toBe(true);
    const changes = await changesSince(t.db, alice, 0);
    expect(changes.changes.every((change) => change.entity === "ticket")).toBe(true);
  });

  test("the asset picker offers a requester the assets of their reporting sites only, and a ticket on an asset takes its site", async () => {
    const here = await asset(labA, "Picker projector");
    const there = await asset(labB, "Other site projector");
    const offered = await ticketAssets(t.db, alice, { q: "projector" });
    expect(offered.map((entry) => entry.id)).toEqual([here.item.id]);
    expect(Object.keys(offered[0]!).sort()).toEqual(["id", "lab", "name", "tag"]);
    expect(await ticketAssets(t.db, bob, { q: "projector" })).toEqual([]);
    expect((await ticketOptions(t.db, alice)).assignees).toEqual([]);

    const made = (await raise(alice, { itemId: here.item.id })).ticket;
    expect(made).toMatchObject({ itemId: here.item.id, labId: labA, itemTag: here.item.tag });
    const refused = await failure(raise(alice, { itemId: there.item.id }));
    expect(refused.issues[0]?.path).toBe("itemId");
    // The same words as for an asset that does not exist.
    expect(refused.issues[0]?.message).toBe((await failure(raise(alice, { itemId: randomUUID() }))).issues[0]?.message);
    expect((await failure(raise(alice, { labId: labB }))).issues[0]?.path).toBe("labId");
  });
});

describe("a ticket never changes an asset, an issue, a work order or stock", () => {
  test("linking work and then resolving and closing the ticket leaves all of them exactly as they were", async () => {
    const pc = await asset(labA, "Linked PC");
    const gloves = (await mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "supply", name: "Ticket gloves", quantity: 20, stockUnit: "boxes" })).item;
    const issue = (await mutate<{ issue: { id: string } }>(t.db, t.admin, "issue.create", { itemId: pc.item.id, summary: "No power", issueTypeIds: [opt("issue_types.power_issue")], affectedQuantity: 1 })).issue;
    const order = (await mutate<{ workOrder: { id: string } }>(t.db, t.admin, "workorder.create", { itemId: pc.item.id, title: "Replace PSU", actionIds: [opt("required_actions.needs_repair")], priorityId: opt("priority.high") })).workOrder;
    const snapshot = async () =>
      JSON.stringify((await t.db.execute(sql`
        select (select row_to_json(i) from (select version, quantity, lifecycle, archived_at from items where id = ${pc.item.id}) i) as item,
          (select row_to_json(s) from (select status, resolved_quantity, version from issues where id = ${issue.id}) s) as issue,
          (select row_to_json(w) from (select status_id, version, completed_at from work_orders where id = ${order.id}) w) as work,
          (select row_to_json(g) from (select quantity, version from items where id = ${gloves.id}) g) as stock,
          (select count(*) from stock_movements) as movements, (select count(*) from assessments) as assessments`)).rows[0]);
    const before = await snapshot();

    let ticket = (await raise(alice, { itemId: pc.item.id })).ticket;
    await mutate(t.db, techA, "ticket.link", { ticketId: ticket.id, issueId: issue.id });
    await mutate(t.db, techA, "ticket.link", { ticketId: ticket.id, workOrderId: order.id });
    await mutate(t.db, techA, "ticket.link", { ticketId: ticket.id, workOrderId: order.id }); // linking twice keeps one link
    const linked = await ticketDetail(t.db, techA, ticket.id);
    expect(linked.links.map((link) => link.kind).sort()).toEqual(["issue", "workOrder"]);
    expect((await ticketDetail(t.db, alice, ticket.id)).links).toEqual([]);

    ticket = (await step(techA, await getTicket(t.db, techA, ticket.id), "triaged")).ticket;
    ticket = (await mutate<T>(t.db, techA, "ticket.assign", { id: ticket.id, expectedVersion: ticket.version, assigneeId: techA.id })).ticket;
    ticket = (await step(techA, ticket, "in_progress")).ticket;
    ticket = (await step(techA, ticket, "resolved", "Power supply replaced.")).ticket;
    const mine = await getTicket(t.db, alice, ticket.id);
    await mutate(t.db, alice, "ticket.close", { id: mine.id, expectedVersion: mine.version });

    expect(await snapshot()).toBe(before);
  });

  test("work in a site the technician cannot see cannot be linked, and something that is neither is refused the same way", async () => {
    const far = await asset(labB, "Far PC");
    const order = (await mutate<{ workOrder: { id: string } }>(t.db, t.admin, "workorder.create", { itemId: far.item.id, title: "Far work", actionIds: [opt("required_actions.needs_repair")], priorityId: opt("priority.low") })).workOrder;
    const ticket = (await raise(alice, { labId: labA })).ticket;
    const refused = await failure(mutate(t.db, techA, "ticket.link", { ticketId: ticket.id, workOrderId: order.id }));
    expect(refused.issues[0]?.path).toBe("target");
    expect(refused.issues[0]?.message).toBe((await failure(mutate(t.db, techA, "ticket.link", { ticketId: ticket.id, workOrderId: randomUUID() }))).issues[0]?.message);
  });
});

describe("queues, search and what the database itself refuses", () => {
  test("the queues count what they list, and search finds a ticket by its reference", async () => {
    const counts = await ticketCounts(t.db, t.admin);
    for (const view of ["unassigned", "open", "waiting", "confirm", "overdue", "mine", "all"] as const) {
      expect((await listTickets(t.db, t.admin, { view })).total, view).toBe(counts[view]);
    }
    const made = (await raise(t.admin, { subject: "Findable by number" })).ticket;
    expect((await listTickets(t.db, t.admin, { q: made.ref })).tickets.map((ticket) => ticket.id)).toContain(made.id);
    expect((await listTickets(t.db, t.admin, { q: "findable by" })).tickets[0]?.id).toBe(made.id);
    const page = await listTickets(t.db, t.admin, { view: "all", limit: 2 });
    expect(page.tickets).toHaveLength(2);
    expect(page.nextCursor).toBe("2");
  });

  test("a due date in the past puts an open ticket in Overdue, and resolving takes it out", async () => {
    let ticket = (await raise(alice, { labId: labA })).ticket;
    ticket = (await mutate<T>(t.db, techA, "ticket.update", { id: ticket.id, expectedVersion: (await getTicket(t.db, techA, ticket.id)).version, categoryId: ticket.categoryId, priorityId: opt("priority.high"), dueDate: "2020-01-01", labId: labA })).ticket;
    expect(ticket).toMatchObject({ overdue: true, priorityKey: "priority.high" });
    expect((await listTickets(t.db, techA, { view: "overdue" })).tickets.map((entry) => entry.id)).toContain(ticket.id);
    ticket = (await step(techA, ticket, "triaged")).ticket;
    ticket = (await mutate<T>(t.db, techA, "ticket.assign", { id: ticket.id, expectedVersion: ticket.version, assigneeId: techA.id })).ticket;
    ticket = (await step(techA, ticket, "in_progress")).ticket;
    ticket = (await step(techA, ticket, "resolved", "Done.")).ticket;
    expect(ticket.overdue).toBe(false);
  });

  test("the conversation and the history cannot be edited or removed, even by the application's own database role", async () => {
    const made = (await raise(bob)).ticket;
    await mutate(t.db, bob, "ticket.comment", { ticketId: made.id, body: "Kept for good." });
    await expect(t.db.execute(sql`update ticket_comments set body = 'changed' where ticket_id = ${made.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from ticket_events where ticket_id = ${made.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from tickets where id = ${made.id}`)).rejects.toThrow();
  });

  test("a local workspace queues no email", async () => {
    expect(Number((await t.db.execute(sql`select count(*)::int as n from email_outbox`)).rows[0]?.n)).toBe(0);
  });
});

describe("the way back from work to its tickets", () => {
  test("a work order names the tickets linked to it, to those who may open them and to nobody else", async () => {
    const pc = await asset(labA, "Back-link PC");
    const order = (await mutate<{ workOrder: { id: string } }>(t.db, t.admin, "workorder.create", { itemId: pc.item.id, title: "Back-link work", actionIds: [opt("required_actions.needs_repair")], priorityId: opt("priority.low") })).workOrder;
    const ticket = (await raise(alice, { itemId: pc.item.id })).ticket;
    await mutate(t.db, techA, "ticket.link", { ticketId: ticket.id, workOrderId: order.id });
    expect(await ticketsForWork(t.db, techA, { workOrderIds: [order.id] })).toEqual({ [order.id]: [{ id: ticket.id, ref: ticket.ref }] });
    expect(await ticketsForWork(t.db, t.admin, { workOrderIds: [order.id] })).toEqual({ [order.id]: [{ id: ticket.id, ref: ticket.ref }] });
    expect(await ticketsForWork(t.db, techB, { workOrderIds: [order.id] })).toEqual({});
    expect(await ticketsForWork(t.db, approver, { workOrderIds: [order.id] })).toEqual({});
    expect(await ticketsForWork(t.db, t.admin, {})).toEqual({});
  });
});

describe("email alerts in a shared workspace", () => {
  const cloud = async <R>(run: () => Promise<R>): Promise<R> => {
    process.env.AM_MODE = "cloud";
    try {
      return await run();
    } finally {
      delete process.env.AM_MODE;
    }
  };
  const queued = async (userId: string) =>
    (await t.db.execute(sql`select subject, body, status, attempts from email_outbox where user_id = ${userId} order by created_at, id`)).rows as { subject: string; body: string; status: string; attempts: number }[];

  test("a reply queues one email for the requester however often the save is sent; an internal note queues none and its words go nowhere", async () => {
    const made = (await raise(alice, { labId: labA })).ticket;
    const before = (await queued(alice.id)).length;
    const requestId = randomUUID();
    await cloud(async () => {
      await mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "We will be there at two." }, requestId);
      await mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "We will be there at two." }, requestId);
      await mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "Secret: the unit is under recall.", internal: true });
    });
    const mine = (await queued(alice.id)).slice(before);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ status: "queued", attempts: 0 });
    expect(mine[0]!.subject).toContain(made.ref);
    const everything = JSON.stringify((await t.db.execute(sql`select subject, body from email_outbox`)).rows);
    expect(everything).not.toContain("recall");
    // The reply's own words are not in the email either: it points back into the application.
    expect(everything).not.toContain("at two");
    expect(mine[0]!.body).toContain("Replies to this email are not read");
  });

  test("sending marks a message as sent once; a failure is kept and retried; after the last attempt it is given up on, not lost", async () => {
    await t.db.execute(sql`update email_outbox set status = 'sent', sent_at = now() where status = 'queued'`);
    const made = (await raise(alice, { labId: labA })).ticket;
    await cloud(() => mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "First." }));
    const sent: EmailMessage[] = [];
    const down = { name: "down", send: async () => { throw new Error("connection refused"); } };
    expect(await deliverOutbox(t.db, down)).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect((await queued(alice.id)).at(-1)).toMatchObject({ status: "queued", attempts: 1 });

    const up = { name: "up", send: async (message: EmailMessage) => void sent.push(message) };
    expect(await deliverOutbox(t.db, up)).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: alice.login });
    expect(sent[0]!.text).toContain(`/tickets/${made.id}`);
    // Nothing is left to send, so a second pass sends nothing again.
    expect(await deliverOutbox(t.db, up)).toEqual({ sent: 0, retry: 0, failed: 0 });
    expect(sent).toHaveLength(1);

    await cloud(() => mutate(t.db, techA, "ticket.comment", { ticketId: made.id, body: "Second." }));
    for (let attempt = 1; attempt < MAX_EMAIL_ATTEMPTS; attempt++) expect(await deliverOutbox(t.db, down)).toMatchObject({ retry: 1 });
    expect(await deliverOutbox(t.db, down)).toEqual({ sent: 0, retry: 0, failed: 1 });
    expect((await queued(alice.id)).at(-1)).toMatchObject({ status: "failed", attempts: MAX_EMAIL_ATTEMPTS });
  });
});

describe("where a file's bytes are kept can be replaced without the callers changing", () => {
  test("with another store in place, a file is kept there once, read back intact, and a damaged copy is refused", async () => {
    const kept = new Map<string, Buffer>();
    let puts = 0;
    const memory: FileStore = {
      name: "memory",
      has: async (sha256, size) => kept.get(sha256)?.length === size,
      put: async (sha256, bytes) => void (puts++, kept.set(sha256, bytes)),
      get: async (sha256) => kept.get(sha256) ?? null,
    };
    const restore = useFileStore(memory);
    try {
      const bytes = Buffer.concat([PNG, Buffer.from(randomUUID())]);
      const first = await storeFile(t.db, alice, { name: "a.png", bytes, purpose: "ticket" });
      await storeFile(t.db, alice, { name: "again.png", bytes, purpose: "ticket" });
      expect(puts).toBe(1);
      const file = await requireFileRead(t.db, alice, first.id);
      expect((await fileBytes(file)).equals(bytes)).toBe(true);
      kept.set(file.sha256, Buffer.from("not the same bytes"));
      await expect(fileBytes(file)).rejects.toThrow(/missing|damaged/);
    } finally {
      restore();
    }
  });
});
