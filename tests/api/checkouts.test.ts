import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { listCheckouts, listRequests, type Checkout, type CheckoutRequest } from "@/lib/server/movements/checkouts";
import { addLab, failure, formerStaff, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number } };
type Out = { checkout: Checkout };
type Req = { request: CheckoutRequest };
let t: TestDb;
let labA: string;
let labB: string;
let tech: Actor;
let kits: string;
let camera: string;

const item = (labId: string, name: string, quantity?: number) =>
  mutate<One>(t.db, t.admin, "item.create", quantity ? { labId, kind: "equipment", name, tracking: "group", quantity } : { labId, kind: "equipment", name, tracking: "individual" });
const hand = (payload: Record<string, unknown>, actor: Actor = tech, requestId?: string) => mutate<Out>(t.db, actor, "checkout.create", payload, requestId);
const toPerson = (itemId: string, name: string, quantity = 1) => hand({ itemId, quantity, recipientKind: "person", recipientName: name });
const back = (checkout: Checkout, quantity?: number, note?: string) => mutate<Out>(t.db, tech, "checkout.return", { id: checkout.id, expectedVersion: checkout.version, quantity, note });
const rowsOf = async (sql: string, values: unknown[]) => (await t.owner.query(sql, values)).rows;

let opt: Record<string, string>;
const WEEK = "2026-10-02";
const asset = async (labId: string, name: string, quantity?: number) => (await item(labId, name, quantity)).item.id;
const weekly = async (labId: string, itemId: string, groups: unknown[]) => {
  const { inspection } = await mutate<{ inspection: { id: string } }>(t.db, t.admin, "inspection.open", { labId, weekEnding: WEEK });
  await mutate(t.db, t.admin, "inspection.observe", { inspectionId: inspection.id, itemId, groups });
};
const result = (condition: string, quantity = 1, presence = "present") => ({ quantity, presence, condition });
const tagOf = async (itemId: string) => (await rowsOf("select tag from items where id = $1", [itemId]))[0].tag as string;

beforeAll(async () => {
  t = await openTestDb("lr3_checkout");
  await itemsExistSince(t, "2026-01-01");
  opt = Object.fromEntries((await t.owner.query("select id, seed_key from ref_options where seed_key is not null")).rows.map((row: { id: string; seed_key: string }) => [row.seed_key, row.id]));
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  tech = t.admin;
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
    const second = (await hand({ itemId: kits, quantity: 3, recipientKind: "person", recipientName: "Tina Teacher", purpose: "Robotics club", dueDate: "2099-01-31" })).checkout;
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
    expect(done.returns.map((entry) => [entry.quantity, entry.reason, entry.receivedBy])).toEqual([[2, "return", "Local workspace"], [2, "return", "Local workspace"]]);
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
    // a staff member is no longer a recipient: a person or a place is named in words
    expect((await failure(hand({ itemId: spare, recipientKind: "user", recipientUserId: t.admin.id }))).issues[0]?.path).toBe("recipientKind");
  });
});

/** New checkouts never wait for acceptance, so a row that still waits (made before that changed) is set up directly. */
const waiting = async (checkout: Checkout) => {
  await t.owner.query("update checkouts set acceptance = 'pending' where id = $1", [checkout.id]);
  return (await listCheckouts(t.db, t.admin, { ids: [checkout.id] }))[0] as Checkout;
};

describe("scenario G: confirming receipt", () => {
  test("a new checkout never waits for acceptance", async () => {
    const probe = (await item(labA, "Oscilloscope probe")).item.id;
    const made = (await hand({ itemId: probe, recipientKind: "person", recipientName: "Tina Teacher", requireAcceptance: true })).checkout;
    expect(made.acceptance).toBe("not_required");
    await back(made);
  });

  test("a checkout already waiting for acceptance can be confirmed by the operator", async () => {
    const meter2 = (await item(labA, "Function generator")).item.id;
    const one = await waiting((await hand({ itemId: meter2, recipientKind: "person", recipientName: "Tina Teacher" })).checkout);
    expect(one.acceptance).toBe("pending");
    const accepted = (await mutate<Out>(t.db, t.admin, "checkout.respond", { id: one.id, expectedVersion: one.version, decision: "accepted" })).checkout;
    expect(accepted.acceptance).toBe("accepted");
    await back(accepted);

    const two = await waiting((await hand({ itemId: meter2, recipientKind: "person", recipientName: "Tina Teacher" })).checkout);
    const returned = (await mutate<Out>(t.db, t.admin, "checkout.return", { id: two.id, expectedVersion: two.version })).checkout;
    expect(returned).toMatchObject({ acceptance: "cancelled", status: "returned" });
  });

  test("a waiting handover is answered once; an answer for an earlier handover cannot touch a later one", async () => {
    const meter = (await item(labA, "LCR meter")).item.id;
    const first = await waiting((await hand({ itemId: meter, recipientKind: "person", recipientName: "Tina Teacher" })).checkout);
    expect(first.acceptance).toBe("pending");
    // it is listed with the handovers waiting to be confirmed
    expect((await listCheckouts(t.db, tech, { awaitingMe: true })).map((entry) => entry.id)).toEqual([first.id]);
    const respond = (checkout: Checkout, decision: string, actor: Actor, note?: string, requestId?: string) =>
      mutate<Out>(t.db, actor, "checkout.respond", { id: checkout.id, expectedVersion: checkout.version, decision, note }, requestId);

    // it comes back before it was confirmed: the waiting confirmation is cancelled
    const returned = (await back(first)).checkout;
    expect(returned.acceptance).toBe("cancelled");
    const second = await waiting((await hand({ itemId: meter, recipientKind: "person", recipientName: "Tina Teacher" })).checkout);
    // the old link, even with the old record's current version, changes nothing
    expect((await failure(respond(returned, "declined", tech, "Not mine"))).code).toBe("NOT_PENDING");
    expect((await listCheckouts(t.db, tech, { ids: [second.id] }))[0]).toMatchObject({ status: "active", acceptance: "pending" });

    const accepted = (await respond(second, "accepted", tech)).checkout;
    expect(accepted).toMatchObject({ acceptance: "accepted", status: "active" });
    expect((await failure(respond(accepted, "declined", tech, "Changed my mind"))).code).toBe("NOT_PENDING");
    await back(accepted);
  });

  test("N03: a recipient who denies having the units does not put them back on the shelf", async () => {
    const tablets = (await item(labA, "Tablet", 5)).item.id;
    const third = await waiting((await hand({ itemId: tablets, quantity: 5, recipientKind: "person", recipientName: "Tina Teacher" })).checkout);
    expect((await failure(mutate(t.db, tech, "checkout.respond", { id: third.id, expectedVersion: third.version, decision: "declined" }))).issues[0]?.path).toBe("note");
    const requestId = randomUUID();
    const payload = { id: third.id, expectedVersion: third.version, decision: "declined", note: "I never received these" };
    const declined = (await mutate<Out>(t.db, tech, "checkout.respond", payload, requestId)).checkout;
    await mutate<Out>(t.db, tech, "checkout.respond", payload, requestId);
    // The dispute is recorded; nothing is recorded as returned, and all five are still out.
    expect(declined).toMatchObject({ status: "active", acceptance: "declined", outstanding: 5, returns: [] });
    expect((await rowsOf("select count(*)::int as n from checkout_returns where checkout_id = $1", [third.id]))[0].n).toBe(0);
    // So none of them can be handed to anyone else, moved or counted away.
    expect((await failure(toPerson(tablets, "Next class", 1))).code).toBe("NOT_AVAILABLE");
    expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: tablets, quantity: 1 }] }))).code).toBe("CHECKED_OUT");

    // Three are found and their return recorded; the other two are accounted for as lost.
    const found = (await mutate<Out>(t.db, tech, "checkout.return", { id: declined.id, expectedVersion: declined.version, quantity: 3, note: "Found in room 12" })).checkout;
    expect(found).toMatchObject({ status: "active", acceptance: "declined", outstanding: 2 });
    const recover = (payload: Record<string, unknown>, actor: Actor = t.admin) => mutate<Out>(t.db, actor, "checkout.recover", { id: found.id, expectedVersion: found.version, ...payload });
    expect((await failure(recover({ note: "Gone" }))).issues[0]?.path).toBe("disposition"); // a note alone closes nothing
    expect((await failure(recover({ disposition: "lost" }))).issues[0]?.path).toBe("note");
    const closed = (await recover({ disposition: "lost", note: "Not found after a search of both labs" })).checkout;
    expect(closed).toMatchObject({ status: "returned", outstanding: 0 });
    expect(closed.returns.map((entry) => [entry.quantity, entry.reason])).toEqual(expect.arrayContaining([[3, "return"], [2, "lost"]]));
    // The lost units are off the record: the pool is three, and only three can be lent.
    expect((await rowsOf("select quantity, lifecycle from items where id = $1", [tablets]))[0]).toEqual({ quantity: 3, lifecycle: "active" });
    expect((await failure(toPerson(tablets, "Next class", 4))).code).toBe("NOT_AVAILABLE");
    await back((await toPerson(tablets, "Next class", 3)).checkout);
    expect((await rowsOf("select count(*)::int as n from audit_events where action = 'item.lost' and entity_id = $1", [tablets]))[0].n).toBe(1);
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

  test("a checkout that cannot be returned normally can be closed, with an explanation", async () => {
    const drill = (await item(labA, "Cordless drill")).item.id;
    const lost = (await toPerson(drill, "Contractor, left the site")).checkout;
    const recover = (note?: string, disposition = "found") => mutate<Out>(t.db, t.admin, "checkout.recover", { id: lost.id, expectedVersion: lost.version, disposition, note });
    expect((await failure(recover())).issues[0]?.path).toBe("note");
    const closed = (await recover("Contractor untraceable since March; drill found in store room")).checkout;
    expect(closed).toMatchObject({ status: "returned" });
    expect(closed.returns[0]).toMatchObject({ reason: "recovery", receivedBy: "Local workspace" });
    expect((await rowsOf("select count(*)::int as n from audit_events where action = 'checkout.recover' and entity_id = $1", [lost.id]))[0].n).toBe(1);
    await back((await toPerson(drill, "Site office")).checkout); // found: it can be lent again

    // A single asset written off as lost leaves the record's active life and can never be handed out again.
    const laser = (await item(labA, "Laser level")).item.id;
    const gone = (await toPerson(laser, "Contractor, left the site")).checkout;
    await mutate<Out>(t.db, t.admin, "checkout.recover", { id: gone.id, expectedVersion: gone.version, disposition: "lost", note: "Never returned; reported to the office" });
    expect((await rowsOf("select lifecycle from items where id = $1", [laser]))[0].lifecycle).toBe("lost");
    expect((await failure(toPerson(laser, "Anyone"))).status).toBeGreaterThanOrEqual(400);
  });
});

describe("requests", () => {
  test("a request sets nothing aside; it is fulfilled in parts by real handovers", async () => {
    const boards = (await item(labA, "Breadboard", 8)).item.id;
    const request = (await mutate<Req>(t.db, tech, "request.create", { itemId: boards, quantity: 5, purpose: "Year 9 practical", neededBy: "2099-03-01" })).request;
    expect(request).toMatchObject({ ref: "RQ-00001", status: "pending", outstanding: 5, requester: "Local workspace" });
    // nothing is reserved: all eight can still be handed to someone else
    const other = (await toPerson(boards, "Another class", 8)).checkout;
    await back(other);

    const fulfil = (quantity: number) => hand({ itemId: boards, quantity, recipientKind: "person", recipientName: "Tina Teacher", requestId: request.id });
    expect((await fulfil(2)).checkout.requestRef).toBe("RQ-00001");
    expect((await listRequests(t.db, tech, { ids: [request.id] }))[0]).toMatchObject({ status: "partly_fulfilled", fulfilledQuantity: 2, outstanding: 3 });
    expect((await failure(fulfil(4))).issues[0]?.message).toBe("The request has 3 still to hand out.");
    await fulfil(3);
    expect((await listRequests(t.db, tech, { ids: [request.id] }))[0]).toMatchObject({ status: "fulfilled", outstanding: 0 });
    expect((await failure(fulfil(1))).code).toBe("REQUEST_CLOSED");
    expect((await failure(hand({ itemId: kits, quantity: 1, recipientKind: "person", recipientName: "X", requestId: request.id }))).issues[0]?.path).toBe("requestId");
  });

  test("one's own request is withdrawn without a reason; someone else's is declined with one", async () => {
    const admin = t.admin;
    // A request made before the upgrade by a staff account.
    const former = await formerStaff(t, "Custody Former");
    const theirs = (await mutate<Req>(t.db, former, "request.create", { itemId: kits, quantity: 2 })).request;
    const cancel = (request: CheckoutRequest, note?: string) => mutate<Req>(t.db, admin, "request.cancel", { id: request.id, expectedVersion: request.version, note });
    expect((await failure(cancel(theirs))).issues[0]?.path).toBe("note");
    expect((await cancel(theirs, "Kits reserved for exams that week")).request).toMatchObject({ status: "cancelled", closeNote: "Kits reserved for exams that week" });
    expect((await failure(cancel(theirs, "Again"))).code).toBe("VERSION_CONFLICT");
    const own = (await mutate<Req>(t.db, admin, "request.create", { itemId: kits, quantity: 1 })).request;
    expect((await cancel(own)).request.status).toBe("cancelled");
    // more than exist cannot be asked for
    expect((await failure(mutate(t.db, tech, "request.create", { itemId: kits, quantity: 11 }))).issues[0]?.path).toBe("quantity");
  });
});

describe("what the current condition allows", () => {
  test("a unit found not working in the weekly check cannot be handed out", async () => {
    const lab = (await addLab(t, "Weekly Refusal")).lab.id;
    const pc = await asset(lab, "Dead PC");
    await weekly(lab, pc, [result("not_working")]);
    const refused = await failure(toPerson(pc, "Student"));
    expect(refused).toMatchObject({ status: 409, code: "NOT_USABLE" });
    expect(refused.message).toContain("weekly check");
    expect(refused.message.startsWith(`${await tagOf(pc)}: `)).toBe(true);
    expect((await rowsOf("select count(*)::int as n from checkouts where item_id = $1", [pc]))[0].n).toBe(0);
  });

  test("a grouped item lends only units not known to be broken", async () => {
    const lab = (await addLab(t, "Grouped Refusal")).lab.id;
    const boards = await asset(lab, "Dev boards", 10);
    await toPerson(boards, "Class 1", 4);
    await weekly(lab, boards, [result("not_working", 2), result("working", 8)]);
    const refused = await failure(toPerson(boards, "Class 2", 5));
    expect(refused).toMatchObject({ status: 409, code: "NOT_USABLE" });
    expect(refused.message).toContain("2 units were found not working in the weekly check on");
    expect(refused.message).toContain("4 of 10 are already checked out.");
    expect(refused.issues[0]?.path).toBe("quantity");
    expect((await toPerson(boards, "Class 2", 4)).checkout.quantity).toBe(4);
  });

  test("a partly working unit needs a reason, and the reason is kept", async () => {
    const lab = (await addLab(t, "Partly Working")).lab.id;
    const scope = await asset(lab, "Flaky scope");
    await weekly(lab, scope, [result("needs_repair")]);
    const missing = await failure(toPerson(scope, "Student"));
    expect(missing.issues[0]).toMatchObject({ path: "conditionReason", message: "Say why it is being handed out in this condition." });
    expect((await failure(hand({ itemId: scope, recipientKind: "person", recipientName: "Student", conditionReason: "   " }))).issues[0]?.path).toBe("conditionReason");
    expect((await failure(hand({ itemId: scope, recipientKind: "person", recipientName: "Student", conditionReason: "x".repeat(501) }))).issues[0]?.path).toBe("conditionReason");
    const made = (await hand({ itemId: scope, recipientKind: "person", recipientName: "Student", conditionReason: "  Screen flickers; fine for a demo  " })).checkout;
    expect(made.conditionReason).toBe("Screen flickers; fine for a demo");
    expect((await listCheckouts(t.db, tech, { ids: [made.id] }))[0]?.conditionReason).toBe("Screen flickers; fine for a demo");
    expect((await rowsOf("select condition_reason from checkouts where id = $1", [made.id]))[0].condition_reason).toBe("Screen flickers; fine for a demo");
  });

  test("handover contents are limited and persist independently of condition notes",async()=>{
    const lab=(await addLab(t,"Complete kit")).lab.id;
    const itemId=await asset(lab,"Laptop and bag");
    await weekly(lab,itemId,[result("working")]);
    const input={itemId,recipientKind:"person",recipientName:"Borrower"};
    expect((await failure(hand({...input,included:"x".repeat(501)}))).issues[0]?.path).toBe("included");
    const {checkout}=await hand({...input,included:"  Adapter and bag  "});
    expect((await listCheckouts(t.db,tech,{ids:[checkout.id]}))[0]).toMatchObject({included:"Adapter and bag",conditionReason:null});
  });

  test("a reason given when nothing is wrong is kept as given", async () => {
    const lab = (await addLab(t, "Reason Anyway")).lab.id;
    const pc = await asset(lab, "Good PC");
    await weekly(lab, pc, [result("working")]);
    expect((await hand({ itemId: pc, recipientKind: "person", recipientName: "Student", conditionReason: "Checked it myself" })).checkout.conditionReason).toBe("Checked it myself");
  });

  test("an individual item under active work cannot be handed out; a grouped one can", async () => {
    const lab = (await addLab(t, "Active Work")).lab.id;
    const order = async (itemId: string) => {
      const made = await mutate<{ workOrder: { id: string; version: number } }>(t.db, t.admin, "workorder.create", { itemId, title: "Service", actionIds: [opt["required_actions.needs_repair"]], priorityId: opt["priority.high"] });
      await mutate(t.db, t.admin, "workorder.transition", { id: made.workOrder.id, expectedVersion: made.workOrder.version, to: "work_status.in_progress" });
    };
    const single = await asset(lab, "Serviced PC");
    await order(single);
    const refused = await failure(toPerson(single, "Student"));
    expect(refused).toMatchObject({ status: 409, code: "NOT_USABLE" });
    expect(refused.message).toContain("Work is under way");
    const group = await asset(lab, "Serviced cables", 6);
    await order(group);
    expect((await toPerson(group, "Student", 2)).checkout.quantity).toBe(2);
  });

  test("fulfilling a request follows the same rules", async () => {
    const lab = (await addLab(t, "Request Rules")).lab.id;
    const pc = await asset(lab, "Requested PC");
    const request = (await mutate<Req>(t.db, tech, "request.create", { itemId: pc, quantity: 1 })).request;
    await weekly(lab, pc, [result("not_working")]);
    const refused = await failure(hand({ itemId: pc, recipientKind: "person", recipientName: "Student", requestId: request.id }));
    expect(refused).toMatchObject({ status: 409, code: "NOT_USABLE" });
    expect((await listRequests(t.db, tech, { ids: [request.id] }))[0]).toMatchObject({ status: "pending", fulfilledQuantity: 0 });
  });

  test("an item nobody has checked can be handed out", async () => {
    const lab = (await addLab(t, "Unchecked")).lab.id;
    const pc = await asset(lab, "Unchecked PC");
    expect((await toPerson(pc, "Student")).checkout.conditionReason).toBeNull();
  });

  test("returns are never refused", async () => {
    const lab = (await addLab(t, "Return Anyway")).lab.id;
    const pc = await asset(lab, "Returning PC");
    const out = (await toPerson(pc, "Student")).checkout;
    await weekly(lab, pc, [result("not_working")]);
    expect((await failure(toPerson(pc, "Another"))).code).toBe("NOT_AVAILABLE");
    expect((await back(out)).checkout.status).toBe("returned");
  });
});
