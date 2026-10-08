import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { listCheckouts, listRequests, type Checkout, type CheckoutRequest } from "@/lib/server/checkouts";
import { AppError } from "@/lib/server/errors";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number } };
type Out = { checkout: Checkout };
type Req = { request: CheckoutRequest };
let t: TestDb;
let labA: string;
let labB: string;
let tech: Actor;
let teacher: Actor;
let outsider: Actor;
let kits: string;
let camera: string;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const item = (labId: string, name: string, quantity?: number) =>
  mutate<One>(t.db, t.admin, "item.create", quantity ? { labId, kind: "equipment", name, tracking: "group", quantity } : { labId, kind: "equipment", name, tracking: "individual" });
const hand = (payload: Record<string, unknown>, actor: Actor = tech, requestId?: string) => mutate<Out>(t.db, actor, "checkout.create", payload, requestId);
const toPerson = (itemId: string, name: string, quantity = 1) => hand({ itemId, quantity, recipientKind: "person", recipientName: name });
const back = (checkout: Checkout, quantity?: number, note?: string) => mutate<Out>(t.db, tech, "checkout.return", { id: checkout.id, expectedVersion: checkout.version, quantity, note });
const rowsOf = async (sql: string, values: unknown[]) => (await t.owner.query(sql, values)).rows;

beforeAll(async () => {
  t = await openTestDb("lr3_checkout");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  tech = await addUser(t, "technician", "Custody Tech", [labA]);
  teacher = await addUser(t, "technician", "Tina Teacher", [labB]);
  outsider = await addUser(t, "technician", "Custody Outsider", [labB]);
  kits = (await item(labA, "Arduino kit", 10)).item.id;
  camera = (await item(labA, "Thermal camera")).item.id;
});
afterAll(async () => t.close());

describe("scenario B: the last unit goes to exactly one person", () => {
  test("two handovers of one asset at the same moment: one succeeds, one is told it is taken", async () => {
    const results = await Promise.allSettled([toPerson(camera, "Student A"), toPerson(camera, "Student B")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ status: 409, code: "NOT_AVAILABLE" });
    expect((await rowsOf("select count(*)::int as n from checkouts where item_id = $1 and status = 'active'", [camera]))[0].n).toBe(1);
  });

  test("a group is handed out in parts and never beyond what is free", async () => {
    const first = (await toPerson(kits, "Class 4B", 4)).checkout;
    const second = (await hand({ itemId: kits, quantity: 3, recipientKind: "user", recipientUserId: teacher.id, purpose: "Robotics club", dueDate: "2099-01-31" })).checkout;
    expect(second).toMatchObject({ recipient: "Tina Teacher", outstanding: 3, acceptance: "not_required", overdue: false, dueDate: "2099-01-31" });
    const over = await failure(toPerson(kits, "Class 4C", 4));
    expect(over).toMatchObject({ code: "NOT_AVAILABLE", message: "Only 3 of 10 units of " + (await rowsOf("select tag from items where id = $1", [kits]))[0].tag + " are free; 7 are already checked out." });
    // six at once from two people when only three are free: never more than three go out
    const race = await Promise.allSettled([toPerson(kits, "Racer 1", 3), toPerson(kits, "Racer 2", 3)]);
    expect(race.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((await rowsOf("select sum(quantity - returned_quantity)::int as n from checkouts where item_id = $1 and status = 'active'", [kits]))[0].n).toBe(10);

    // part of a handover comes back; the rest stays out under the same record
    const part = (await back(first, 2, "Two returned after the lesson")).checkout;
    expect(part).toMatchObject({ status: "active", returnedQuantity: 2, outstanding: 2 });
    expect((await failure(back(part, 3))).code).toBe("OVER_RETURN");
    expect((await failure(back(first, 1))).code).toBe("VERSION_CONFLICT"); // a stale screen
    const done = (await back(part)).checkout;
    expect(done).toMatchObject({ status: "returned", outstanding: 0 });
    expect(done.returns.map((entry) => [entry.quantity, entry.reason, entry.receivedBy])).toEqual([[2, "return", "Custody Tech"], [2, "return", "Custody Tech"]]);
    expect((await failure(back(done))).code).toBe("ALREADY_RETURNED");
  });

  test("scenario F: sending the same handover again does not hand out twice", async () => {
    const scope = (await item(labA, "Logic analyser")).item.id;
    const requestId = randomUUID();
    const first = await hand({ itemId: scope, recipientKind: "location", recipientName: "Exam hall" }, tech, requestId);
    const again = await hand({ itemId: scope, recipientKind: "location", recipientName: "Exam hall" }, tech, requestId);
    expect(again.checkout.id).toBe(first.checkout.id);
    expect((await rowsOf("select count(*)::int as n from checkouts where item_id = $1", [scope]))[0].n).toBe(1);
  });

  test("what cannot be handed out", async () => {
    const gloves = (await mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "supply", name: "Nitrile gloves", quantity: 5, stockUnit: "boxes" })).item.id;
    expect((await failure(toPerson(gloves, "Anyone"))).issues[0]?.message).toContain("Supplies are used up");
    const spare = (await item(labA, "Spare probe")).item.id;
    expect((await failure(hand({ itemId: spare, quantity: 2, recipientKind: "person", recipientName: "X" }))).issues[0]?.path).toBe("quantity");
    expect((await failure(hand({ itemId: spare, recipientKind: "person" }))).issues[0]?.path).toBe("recipientName");
    expect((await failure(hand({ itemId: spare, recipientKind: "person", recipientName: "X", dueDate: "2020-01-01" }))).issues[0]?.path).toBe("dueDate");
    expect((await failure(hand({ itemId: spare, recipientKind: "person", recipientName: "X", requireAcceptance: true }))).issues[0]?.path).toBe("requireAcceptance");
    expect((await failure(hand({ itemId: spare, recipientKind: "person", recipientName: "X" }, outsider))).status).toBe(403);
  });
});

describe("scenario G: confirming receipt", () => {
  test("only the recipient answers, once; an answer for an earlier handover cannot touch a later one", async () => {
    const meter = (await item(labA, "LCR meter")).item.id;
    const first = (await hand({ itemId: meter, recipientKind: "user", recipientUserId: teacher.id, requireAcceptance: true })).checkout;
    expect(first.acceptance).toBe("pending");
    // the recipient sees it although they are not assigned to that lab; someone else does not
    expect((await listCheckouts(t.db, teacher, { awaitingMe: true })).map((entry) => entry.id)).toEqual([first.id]);
    expect((await listCheckouts(t.db, outsider, {})).some((entry) => entry.id === first.id)).toBe(false);
    const respond = (checkout: Checkout, decision: string, actor: Actor, note?: string, requestId?: string) =>
      mutate<Out>(t.db, actor, "checkout.respond", { id: checkout.id, expectedVersion: checkout.version, decision, note }, requestId);
    expect((await failure(respond(first, "accepted", outsider))).status).toBe(403);

    // it comes back before the recipient answered: the waiting confirmation is cancelled
    const returned = (await back(first)).checkout;
    expect(returned.acceptance).toBe("cancelled");
    const second = (await hand({ itemId: meter, recipientKind: "user", recipientUserId: teacher.id, requireAcceptance: true })).checkout;
    // the old link, even with the old record's current version, changes nothing
    expect((await failure(respond(returned, "declined", teacher, "Not mine"))).code).toBe("NOT_PENDING");
    expect((await listCheckouts(t.db, tech, { ids: [second.id] }))[0]).toMatchObject({ status: "active", acceptance: "pending" });

    const accepted = (await respond(second, "accepted", teacher)).checkout;
    expect(accepted).toMatchObject({ acceptance: "accepted", status: "active" });
    expect((await failure(respond(accepted, "declined", teacher, "Changed my mind"))).code).toBe("NOT_PENDING");
    await back(accepted);
  });

  test("declining returns the units through the ordinary return, and a repeated click does not return them twice", async () => {
    const third = (await hand({ itemId: kits, quantity: 2, recipientKind: "user", recipientUserId: teacher.id, requireAcceptance: true })).checkout;
    expect((await failure(mutate(t.db, teacher, "checkout.respond", { id: third.id, expectedVersion: third.version, decision: "declined" }))).issues[0]?.path).toBe("note");
    const requestId = randomUUID();
    const payload = { id: third.id, expectedVersion: third.version, decision: "declined", note: "Wrong kits delivered" };
    const declined = (await mutate<Out>(t.db, teacher, "checkout.respond", payload, requestId)).checkout;
    await mutate<Out>(t.db, teacher, "checkout.respond", payload, requestId);
    expect(declined).toMatchObject({ status: "returned", acceptance: "declined", outstanding: 0 });
    expect(declined.returns).toEqual([expect.objectContaining({ quantity: 2, reason: "declined", receivedBy: "Tina Teacher", note: "Wrong kits delivered" })]);
    expect((await rowsOf("select count(*)::int as n from checkout_returns where checkout_id = $1", [third.id]))[0].n).toBe(1);
  });

  test("taking something yourself needs no confirmation", async () => {
    const own = (await hand({ itemId: kits, quantity: 1, recipientKind: "user", recipientUserId: tech.id, requireAcceptance: true })).checkout;
    expect(own.acceptance).toBe("not_required");
    await back(own);
  });
});

describe("units in someone's hands stay accounted for", () => {
  test("they cannot be transferred, moved, retired, archived or counted away", async () => {
    const bench = await item(labA, "Bench vice");
    const out = (await toPerson(bench.item.id, "Workshop volunteer")).checkout;
    expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: bench.item.id }] }))).code).toBe("CHECKED_OUT");
    expect((await failure(mutate(t.db, t.admin, "item.transfer", { id: bench.item.id, expectedVersion: bench.item.version, toLabId: labB }))).code).toBe("CHECKED_OUT");
    expect((await failure(mutate(t.db, t.admin, "item.retire", { id: bench.item.id, expectedVersion: bench.item.version, lifecycle: "retired", reason: "Old" }))).code).toBe("CHECKED_OUT");
    expect((await failure(mutate(t.db, t.admin, "item.archive", { id: bench.item.id }))).code).toBe("CHECKED_OUT");

    const group = await item(labA, "Soldering iron", 10);
    const lent = (await toPerson(group.item.id, "Evening class", 6)).checkout;
    expect((await failure(mutate(t.db, t.admin, "item.update", { id: group.item.id, expectedVersion: group.item.version, name: "Soldering iron", quantity: 5 }))).code).toBe("CHECKED_OUT");
    expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: group.item.id, quantity: 5 }] }))).code).toBe("CHECKED_OUT");
    // the four that are free can still go
    await mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: group.item.id, quantity: 4 }] });

    // a return is always possible, even if the record has since been archived
    await t.owner.query("update items set archived_at = now() where id = $1", [bench.item.id]);
    expect((await back(out)).checkout.status).toBe("returned");
    await back(lent);
  });

  test("an administrator can close a checkout that cannot be returned normally, with an explanation", async () => {
    const drill = (await item(labA, "Cordless drill")).item.id;
    const lost = (await toPerson(drill, "Contractor, left the site")).checkout;
    const recover = (actor: Actor, note?: string) => mutate<Out>(t.db, actor, "checkout.recover", { id: lost.id, expectedVersion: lost.version, note });
    expect((await failure(recover(tech, "Gone"))).status).toBe(403);
    expect((await failure(recover(t.admin))).issues[0]?.path).toBe("note");
    const closed = (await recover(t.admin, "Contractor untraceable since March; drill found in store room")).checkout;
    expect(closed).toMatchObject({ status: "returned" });
    expect(closed.returns[0]).toMatchObject({ reason: "recovery", receivedBy: "Aisyah Admin" });
    expect((await rowsOf("select count(*)::int as n from audit_events where action = 'checkout.recover' and entity_id = $1", [lost.id]))[0].n).toBe(1);
  });
});

describe("requests", () => {
  test("a request sets nothing aside; it is fulfilled in parts by real handovers", async () => {
    const boards = (await item(labA, "Breadboard", 8)).item.id;
    const request = (await mutate<Req>(t.db, tech, "request.create", { itemId: boards, quantity: 5, purpose: "Year 9 practical", neededBy: "2099-03-01" })).request;
    expect(request).toMatchObject({ ref: "RQ-00001", status: "pending", outstanding: 5, requester: "Custody Tech" });
    // nothing is reserved: all eight can still be handed to someone else
    const other = (await toPerson(boards, "Another class", 8)).checkout;
    await back(other);

    const fulfil = (quantity: number) => hand({ itemId: boards, quantity, recipientKind: "user", recipientUserId: teacher.id, requestId: request.id });
    expect((await fulfil(2)).checkout.requestRef).toBe("RQ-00001");
    expect((await listRequests(t.db, tech, { ids: [request.id] }))[0]).toMatchObject({ status: "partly_fulfilled", fulfilledQuantity: 2, outstanding: 3 });
    expect((await failure(fulfil(4))).issues[0]?.message).toBe("The request has 3 still to hand out.");
    await fulfil(3);
    expect((await listRequests(t.db, tech, { ids: [request.id] }))[0]).toMatchObject({ status: "fulfilled", outstanding: 0 });
    expect((await failure(fulfil(1))).code).toBe("REQUEST_CLOSED");
    expect((await failure(hand({ itemId: kits, quantity: 1, recipientKind: "person", recipientName: "X", requestId: request.id }))).issues[0]?.path).toBe("requestId");
  });

  test("the requester can withdraw; lab staff must give a reason; others cannot", async () => {
    const admin = t.admin;
    const mine = (await mutate<Req>(t.db, admin, "request.create", { itemId: kits, quantity: 2 })).request;
    const cancel = (request: CheckoutRequest, actor: Actor, note?: string) => mutate<Req>(t.db, actor, "request.cancel", { id: request.id, expectedVersion: request.version, note });
    expect((await failure(cancel(mine, outsider, "No"))).status).toBe(403);
    expect((await failure(cancel(mine, tech))).issues[0]?.path).toBe("note");
    expect((await cancel(mine, tech, "Kits reserved for exams that week")).request).toMatchObject({ status: "cancelled", closeNote: "Kits reserved for exams that week" });
    expect((await failure(cancel(mine, admin))).code).toBe("VERSION_CONFLICT");
    const own = (await mutate<Req>(t.db, admin, "request.create", { itemId: kits, quantity: 1 })).request;
    expect((await cancel(own, admin)).request.status).toBe("cancelled");
    // someone with no access to the lab cannot ask for its items, and more than exist cannot be asked for
    expect((await failure(mutate(t.db, outsider, "request.create", { itemId: kits, quantity: 1 }))).status).toBe(403);
    expect((await failure(mutate(t.db, tech, "request.create", { itemId: kits, quantity: 11 }))).issues[0]?.path).toBe("quantity");
  });
});
