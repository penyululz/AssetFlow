/**
 * Sync for tickets: a device's first copy, what it is told afterwards, and what it may send back.
 * The "device" here is nothing but the three calls, made in the order a device would make them.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { listReference, type RefOption } from "@/lib/server/reference";
import { newSyncGeneration, SYNC_PROTOCOL, syncBootstrap, syncPull, syncPush, type PushAck, type TicketSnapshot } from "@/lib/server/sync";
import { getTicket, ticketDetail, visibleTicketIds, type Ticket } from "@/lib/server/tickets";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type T = { ticket: Ticket };

let t: TestDb;
let labA: string;
let options: RefOption[];
let tech: Actor;
let alice: Actor;
let bob: Actor;
const opt = (key: string) => options.find((option) => option.seedKey === key)!.id;

beforeAll(async () => {
  t = await openTestDb("lr3_sync");
  labA = (await addLab(t, "North Depot")).lab.id;
  options = await listReference(t.db, t.admin, {});
  tech = await addUser(t, "technician", "Tara Tech", [labA]);
  alice = await addUser(t, "requester", "Alice Asker", [labA]);
  bob = await addUser(t, "requester", "Bob Asker");
});
afterAll(async () => t.close());

const raise = (actor: Actor, subject: string, extra: Record<string, unknown> = {}) =>
  mutate<T>(t.db, actor, "ticket.create", { subject, description: "Details.", categoryId: opt("ticket_category.other"), ...extra });

/** Reads every page of a bootstrap, as a device does. */
async function firstCopy(actor: Actor) {
  const tickets: TicketSnapshot[] = [];
  let page = await syncBootstrap(t.db, actor);
  const first = page;
  tickets.push(...page.tickets);
  while (page.next) {
    page = await syncBootstrap(t.db, actor, page.next);
    tickets.push(...page.tickets);
  }
  return { generation: first.generation, cursor: first.changeCursor, options: first.options, tickets };
}
const ack = (acks: PushAck[], requestId: string) => acks.find((entry) => entry.requestId === requestId)!;

describe("a device's first copy", () => {
  test("holds exactly what the person may open, in pages, and never an internal note", async () => {
    for (let n = 0; n < 30; n++) await raise(alice, `Alice ${n}`, { labId: labA });
    const hers = (await raise(alice, "With a note", { labId: labA })).ticket;
    await mutate(t.db, tech, "ticket.comment", { ticketId: hers.id, body: "Staff only: suspected misuse.", internal: true });
    await mutate(t.db, tech, "ticket.comment", { ticketId: hers.id, body: "We are on it." });
    await raise(bob, "Bob private");

    const copy = await firstCopy(alice);
    expect(copy.tickets).toHaveLength(31);
    expect(copy.tickets.every((entry) => entry.ticket.requesterId === alice.id)).toBe(true);
    expect(copy.options?.assignees).toEqual([]);
    const text = JSON.stringify(copy);
    expect(text).not.toContain("suspected misuse");
    expect(text).not.toContain("Bob private");
    expect(text).toContain("We are on it.");

    // The technician's copy of the same ticket does carry the note.
    const staff = await firstCopy(tech);
    expect(JSON.stringify(staff.tickets.find((entry) => entry.ticket.id === hers.id))).toContain("suspected misuse");
    expect((await syncBootstrap(t.db, alice)).protocol).toBe(SYNC_PROTOCOL);
  });
});

describe("what a device is told afterwards", () => {
  test("held-ticket access uses the same role rules with at most two queries for a batch of 500 IDs", async () => {
    const mine = (await raise(alice, "Visible by ownership")).ticket;
    const inSite = (await raise(t.admin, "Visible by site", { labId: labA })).ticket;
    const assigned = (await raise(bob, "Visible by assignment")).ticket;
    await mutate(t.db, t.admin, "ticket.assign", { id: assigned.id, expectedVersion: assigned.version, assigneeId: tech.id });
    const privateTicket = (await raise(bob, "Visible only to Bob and administrators")).ticket;
    const approver = await addUser(t, "approver", "Sync Approver");
    const ids = [mine.id, inSite.id, assigned.id, privateTicket.id, ...Array.from({ length: 496 }, () => randomUUID())];
    for (const [actor, expected] of [[t.admin, ids.slice(0, 4)], [tech, [inSite.id, assigned.id]], [alice, [mine.id]], [approver, []]] as const) {
      const execute = vi.spyOn(t.db, "execute");
      try {
        expect((await visibleTicketIds(t.db, actor, ids)).sort()).toEqual([...expected].sort());
        expect(execute.mock.calls.length).toBeLessThanOrEqual(2);
      } finally { execute.mockRestore(); }
    }
  });

  test("a pull brings whole current records of what changed and is visible, and says nothing about anything else", async () => {
    const copy = await firstCopy(alice);
    const mine = (await raise(alice, "Changed later", { labId: labA })).ticket;
    await raise(bob, "Not for Alice");
    const seen = await getTicket(t.db, tech, mine.id);
    await mutate(t.db, tech, "ticket.transition", { id: seen.id, expectedVersion: seen.version, to: "triaged" });
    await mutate(t.db, tech, "ticket.comment", { ticketId: mine.id, body: "Hidden from the requester.", internal: true });

    const pulled = await syncPull(t.db, alice, { since: copy.cursor, generation: copy.generation });
    expect(pulled).toMatchObject({ reset: false, more: false });
    expect(pulled.tickets.map((entry) => entry.ticket.id)).toEqual([mine.id]);
    expect(pulled.tickets[0]!.ticket.status).toBe("triaged");
    expect(JSON.stringify(pulled)).not.toContain("Hidden from the requester");
    expect(JSON.stringify(pulled)).not.toContain("Not for Alice");

    // Nothing new: nothing sent, and the cursor stays where it is.
    const again = await syncPull(t.db, alice, { since: pulled.cursor, generation: copy.generation });
    expect(again).toMatchObject({ tickets: [], cursor: pulled.cursor, more: false });
  });

  test("access that was taken away is reported for the tickets the device holds, and only for those", async () => {
    const general = (await raise(bob, "General, then assigned")).ticket;
    const seen = await getTicket(t.db, t.admin, general.id);
    await mutate(t.db, t.admin, "ticket.assign", { id: seen.id, expectedVersion: seen.version, assigneeId: tech.id });
    const copy = await firstCopy(tech);
    expect(copy.tickets.some((entry) => entry.ticket.id === general.id)).toBe(true);

    const now = await getTicket(t.db, t.admin, general.id);
    await mutate(t.db, t.admin, "ticket.assign", { id: now.id, expectedVersion: now.version, assigneeId: null });
    const stranger = randomUUID();
    const pulled = await syncPull(t.db, tech, { since: copy.cursor, generation: copy.generation, held: [general.id, copy.tickets[0]!.ticket.id, stranger] });
    expect(pulled.tickets.some((entry) => entry.ticket.id === general.id)).toBe(false);
    // The one taken away and the one that never existed get the same answer; a ticket still theirs is not listed.
    expect(pulled.removed.sort()).toEqual([general.id, stranger].sort());
  });

  test("a cursor from before a restore, or from the future, starts the device again; its generation is how it knows", async () => {
    const copy = await firstCopy(alice);
    expect((await syncPull(t.db, alice, { since: copy.cursor + 1_000_000, generation: copy.generation })).reset).toBe(true);
    expect((await syncPull(t.db, alice, { since: -5, generation: copy.generation })).reset).toBe(true);
    const next = await newSyncGeneration(t.db);
    const stale = await syncPull(t.db, alice, { since: copy.cursor, generation: copy.generation });
    expect(stale).toMatchObject({ reset: true, tickets: [] });
    expect(stale.generation.startsWith(`${next}:`)).toBe(true);
    expect((await firstCopy(alice)).generation).toBe(stale.generation);
  });
});

describe("what a device may send back", () => {
  test("a ticket and a reply both written offline arrive in order, the reply finding its ticket by the temporary ID", async () => {
    const temp = `temp-${randomUUID()}`;
    const create = { requestId: randomUUID(), action: "ticket.create", tempId: temp, payload: { subject: "Written offline", description: "No signal in the store room.", categoryId: opt("ticket_category.hardware"), labId: labA } };
    const reply = { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: temp, body: "Added before I was back online." } };
    const pushed = await syncPush(t.db, alice, { operations: [create, reply] });
    const made = ack(pushed.acks, create.requestId);
    expect(made.status).toBe("applied");
    const id = (made as { id: string }).id;
    expect(pushed.resolved).toEqual({ [temp]: id });
    expect(ack(pushed.acks, reply.requestId).status).toBe("applied");
    const detail = await ticketDetail(t.db, alice, id);
    expect(detail.ticket.ref).toMatch(/^TKT-\d{6}$/);
    expect(detail.conversation.comments.map((entry) => entry.body)).toEqual(["Added before I was back online."]);

    // Interrupted before the answer arrived: the same push again changes nothing and answers the same.
    const again = await syncPush(t.db, alice, { operations: [create, reply] });
    expect((ack(again.acks, create.requestId) as { id: string }).id).toBe(id);
    expect((await ticketDetail(t.db, alice, id)).conversation.comments).toHaveLength(1);

    // A second reply, sent in a later push, with the mapping the device kept from the first.
    const later = { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: temp, body: "And one more." } };
    expect((await syncPush(t.db, alice, { operations: [later], resolved: pushed.resolved })).acks[0]!.status).toBe("applied");
    expect((await ticketDetail(t.db, alice, id)).conversation.comments).toHaveLength(2);
  });

  test("a refused creation takes its dependants with it; an unrelated change in the same push still goes through", async () => {
    const mine = (await raise(alice, "Existing", { labId: labA })).ticket;
    const temp = `temp-${randomUUID()}`;
    const bad = { requestId: randomUUID(), action: "ticket.create", tempId: temp, payload: { subject: "", description: "No subject.", categoryId: opt("ticket_category.other") } };
    const orphan = { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: temp, body: "For the ticket that was refused." } };
    const fine = { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: mine.id, body: "Still delivered." } };
    const { acks } = await syncPush(t.db, alice, { operations: [bad, orphan, fine] });
    expect(ack(acks, bad.requestId)).toMatchObject({ status: "rejected", code: "VALIDATION" });
    expect((ack(acks, bad.requestId) as { issues: { path: string }[] }).issues[0]?.path).toBe("subject");
    expect(ack(acks, orphan.requestId)).toMatchObject({ status: "rejected", code: "DEPENDENCY" });
    expect(ack(acks, fine.requestId).status).toBe("applied");
  });

  test("permissions are those of now, not of when it was written; what needs a connection is refused; nothing is taken on trust", async () => {
    const bobs = (await raise(bob, "Bob only")).ticket;
    const closed = (await raise(alice, "Closed meanwhile", { labId: labA })).ticket;
    const seen = await getTicket(t.db, t.admin, closed.id);
    await mutate(t.db, t.admin, "ticket.close", { id: seen.id, expectedVersion: seen.version, reason: "Withdrawn." });
    const operations = [
      { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: bobs.id, body: "Not mine." } },
      { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: closed.id, body: "Written before it was closed." } },
      { requestId: randomUUID(), action: "ticket.comment", payload: { ticketId: closed.id, body: "A note.", internal: true } },
      { requestId: randomUUID(), action: "ticket.transition", payload: { id: closed.id, expectedVersion: 1, to: "triaged" } },
      { requestId: randomUUID(), action: "item.archive", payload: { id: randomUUID(), expectedVersion: 1 } },
    ];
    const { acks } = await syncPush(t.db, alice, { operations });
    expect(acks.map((entry) => entry.status)).toEqual(["rejected", "conflict", "rejected", "rejected", "rejected"]);
    expect(acks.map((entry) => (entry as { code: string }).code)).toEqual(["NOT_FOUND", "TICKET_CLOSED", "FORBIDDEN", "NEEDS_CONNECTION", "NEEDS_CONNECTION"]);
    // Refused, not lost: nothing was written, and each answer says why so the device can show it for review.
    expect((await ticketDetail(t.db, t.admin, closed.id)).conversation.comments).toHaveLength(0);
    expect(acks.every((entry) => entry.status === "applied" || (entry as { message: string }).message.length > 0)).toBe(true);
  });

  test("a push is bounded, and a malformed one is refused whole", async () => {
    const many = Array.from({ length: 51 }, () => ({ requestId: randomUUID(), action: "ticket.comment", payload: {} }));
    await expect(syncPush(t.db, alice, { operations: many })).rejects.toMatchObject({ status: 400 });
    await expect(syncPush(t.db, alice, { operations: "nope" })).rejects.toMatchObject({ status: 400 });
    const { acks } = await syncPush(t.db, alice, { operations: [{ action: "ticket.comment", payload: {} }] });
    expect(acks[0]).toMatchObject({ status: "rejected" });
  });

  test("what was pushed comes back on the next pull like any other change", async () => {
    const copy = await firstCopy(alice);
    const create = { requestId: randomUUID(), action: "ticket.create", tempId: "temp-round-trip", payload: { subject: "Round trip", description: "Pushed, then pulled.", categoryId: opt("ticket_category.other") } };
    const pushed = await syncPush(t.db, alice, { operations: [create] });
    const pulled = await syncPull(t.db, alice, { since: copy.cursor, generation: copy.generation });
    expect(pulled.tickets.map((entry) => entry.ticket.id)).toContain(pushed.resolved["temp-round-trip"]);
  });
});
