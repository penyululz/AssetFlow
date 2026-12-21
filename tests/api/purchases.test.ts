import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { listPurchases, sharedPurchase, type Purchase } from "@/lib/server/purchasing/purchases";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type Saved = { purchase: Purchase };
let t: TestDb;
let lab: string;
let tech: Actor;
let approver: Actor;
let paper: string;

const ask = (payload: Record<string, unknown>, actor: Actor = tech) => mutate<Saved>(t.db, actor, "purchase.request", { labId: lab, quantity: 1, ...payload });
const step = (action: string, from: Purchase, payload: Record<string, unknown>, actor: Actor, requestId?: string) =>
  mutate<Saved>(t.db, actor, `purchase.${action}`, { id: from.id, expectedVersion: from.version, ...payload }, requestId);
const stock = async () => (await t.owner.query("select quantity, (select coalesce(sum(delta), 0)::int from stock_movements where item_id = $1) as ledger from items where id = $1", [paper])).rows[0];

beforeAll(async () => {
  t = await openTestDb("lr3_purchase");
  lab = (await addLab(t, "Electronics")).lab.id;
  tech = t.admin;
  approver = t.admin;
  paper = (await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "supply", name: "Solder wire", quantity: 4, stockUnit: "reels" })).item.id;
});
afterAll(async () => t.close());

describe("a purchase request goes through asking, deciding, ordering and receiving", () => {
  test("part approval, an order, and deliveries in parts that are added to stock exactly once", async () => {
    const asked = (await ask({ description: "Solder wire 0.8 mm", itemId: paper, quantity: 20, reason: "Term 2 practicals", neededBy: "2099-02-01" })).purchase;
    expect(asked).toMatchObject({ ref: "PR-00001", status: "requested", unit: "reels", requester: "Local workspace", outstanding: 0 });

    expect((await failure(step("decide", asked, { decision: "rejected" }, approver))).issues[0]?.path).toBe("note");
    expect((await failure(step("decide", asked, { decision: "approved", approvedQuantity: 25 }, approver))).issues[0]?.path).toBe("approvedQuantity");
    expect((await failure(step("decide", asked, { decision: "approved", approvedQuantity: 12 }, approver))).issues[0]?.path).toBe("note"); // fewer needs a reason
    expect((await failure(step("order", asked, { supplier: "RS" }, tech))).code).toBe("NOT_APPROVED");
    const approved = (await step("decide", asked, { decision: "approved", approvedQuantity: 12, note: "Budget covers 12 this term" }, approver)).purchase;
    expect(approved).toMatchObject({ status: "approved", approvedQuantity: 12, decidedBy: "Local workspace", outstanding: 12 });
    expect((await failure(step("decide", approved, { decision: "rejected", note: "Changed my mind" }, approver))).code).toBe("ALREADY_DECIDED");
    expect((await failure(step("receive", approved, { quantity: 1 }, tech))).code).toBe("NOT_ORDERED");

    // nobody is chosen to look after the order: nothing new is written to the "assign to" column
    expect((await failure(step("order", approved, { supplier: "RS Components", ownerId: tech.id }, tech))).issues[0]?.path).toBe("ownerId");
    const ordered = (await step("order", approved, { supplier: "RS Components", orderReference: "PO-4471", expectedDate: "2020-01-15", unitCost: "45.90", currency: "myr", ownerId: "" }, tech)).purchase;
    expect(ordered).toMatchObject({ status: "ordered", supplier: "RS Components", unitCostMinor: 4590, currency: "MYR", owner: null, ownerId: null, late: true });

    // 5 arrive; the same save sent twice counts once
    const requestId = randomUUID();
    const first = (await step("receive", ordered, { quantity: 5, note: "Box 1 of 3" }, tech, requestId)).purchase;
    await step("receive", ordered, { quantity: 5, note: "Box 1 of 3" }, tech, requestId);
    expect(first).toMatchObject({ status: "partly_received", receivedQuantity: 5, outstanding: 7 });
    expect(await stock()).toEqual({ quantity: 9, ledger: 9 });
    expect((await failure(step("receive", first, { quantity: 8 }, tech))).code).toBe("OVER_RECEIPT");
    expect((await failure(step("receive", ordered, { quantity: 1 }, tech))).code).toBe("VERSION_CONFLICT"); // a stale screen
    const done = (await step("receive", first, { quantity: 7 }, tech)).purchase;
    expect(done).toMatchObject({ status: "received", receivedQuantity: 12, outstanding: 0, late: false });
    expect(done.receipts.map((receipt) => [receipt.quantity, receipt.addedToStock, receipt.receivedBy])).toEqual([[5, true, "Local workspace"], [7, true, "Local workspace"]]);
    expect(await stock()).toEqual({ quantity: 16, ledger: 16 });
    expect((await failure(step("receive", done, { quantity: 1 }, tech))).code).toBe("NOT_ORDERED");
    expect((await failure(step("cancel", done, { note: "Too late" }, tech))).code).toBe("ALREADY_CLOSED");
  });

  test("a rejection is final; cancelling keeps what was delivered", async () => {
    const own = (await ask({ description: "Label printer" }, t.admin)).purchase;
    const rejected = (await step("decide", own, { decision: "rejected", note: "Borrow the office one" }, approver)).purchase;
    expect(rejected).toMatchObject({ status: "rejected", decisionNote: "Borrow the office one" });
    expect((await failure(step("order", rejected, { supplier: "X" }, t.admin))).code).toBe("NOT_APPROVED");

    const partial = (await ask({ description: "Oscilloscope probes", quantity: 6 })).purchase;
    const ok = (await step("decide", partial, { decision: "approved" }, approver)).purchase;
    const ordered = (await step("order", ok, { supplier: "Farnell" }, tech)).purchase;
    const some = (await step("receive", ordered, { quantity: 2 }, tech)).purchase;
    expect(some.receipts[0]).toMatchObject({ addedToStock: false }); // no supply named: nothing is added to stock by itself
    expect((await failure(step("cancel", some, {}, tech))).issues[0]?.path).toBe("note");
    const cancelled = (await step("cancel", some, { note: "Supplier discontinued the rest" }, tech)).purchase;
    expect(cancelled).toMatchObject({ status: "cancelled", receivedQuantity: 2, closeNote: "Supplier discontinued the rest" });
  });

  test("a request can name the issue or work order it is for; receiving it changes neither", async () => {
    const pc = (await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Bench PC", tracking: "individual" })).item.id;
    const types = (await t.owner.query("select id from ref_options where seed_key = 'issue_types.battery_issue'")).rows[0].id;
    const issue = await mutate<{ issue: { id: string; ref: string } }>(t.db, tech, "issue.create", { itemId: pc, summary: "CMOS battery flat", issueTypeIds: [types], affectedQuantity: 1, firstIdentified: null });
    const asked = (await ask({ description: "CR2032 battery", issueId: issue.issue.id })).purchase;
    expect(asked.issueRef).toBe(issue.issue.ref);
    const ordered = (await step("order", (await step("decide", asked, { decision: "approved" }, approver)).purchase, { supplier: "Local shop" }, tech)).purchase;
    await step("receive", ordered, { quantity: 1 }, tech);
    expect((await t.owner.query("select status from issues where id = $1", [issue.issue.id])).rows[0].status).toBe("open");
    expect((await listPurchases(t.db, tech, { issueId: issue.issue.id })).map((entry) => entry.description)).toEqual(["CR2032 battery"]);
  });

  test("validation and the open list", async () => {
    expect((await failure(ask({ description: "" }))).issues[0]?.path).toBe("description");
    expect((await failure(ask({ description: "X", quantity: 0 }))).issues[0]?.path).toBe("quantity");
    const otherSupply = (await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Not a supply", tracking: "individual" })).item.id;
    expect((await failure(ask({ description: "X", itemId: otherSupply }))).issues[0]?.path).toBe("itemId");
    await ask({ description: "Still waiting" });
    const open = await listPurchases(t.db, tech, { open: true });
    expect(open.map((entry) => entry.description)).toEqual(["Still waiting"]);
    const all = await listPurchases(t.db, tech, {});
    expect(all[0]!.description).toBe("Still waiting"); // open first
    expect(all.length).toBe(5);
  });

  test("the person who requested a purchase can approve it", async () => {
    const own = (await ask({ description: "Self-approved cable" }, t.admin)).purchase;
    const approved = (await step("decide", own, { decision: "approved" }, t.admin)).purchase;
    expect(approved.status).toBe("approved");
    await step("cancel", approved, { note: "Not needed after all" }, t.admin); // keep the open list as other tests expect it
  });

  test("an estimate and an order date are optional, checked and kept apart from the price paid", async () => {
    expect((await ask({ description: "No estimate" })).purchase).toMatchObject({ estimateMinor: null, estimateCurrency: null });
    expect((await failure(ask({ description: "X", estimatedCost: "lots", currency: "MYR" }))).issues[0]?.path).toBe("estimatedCost");
    const asked = (await ask({ description: "Screen", estimatedCost: "185", currency: "MYR" })).purchase;
    expect(asked).toMatchObject({ estimateMinor: 18500, estimateCurrency: "MYR", unitCostMinor: null });
    const approved = (await step("decide", asked, { decision: "approved" }, approver)).purchase;
    expect((await failure(step("order", approved, { supplier: "Shop", orderDate: "2999-01-01" }, tech))).issues[0]?.path).toBe("orderDate");
    const ordered = (await step("order", approved, { supplier: "Shop", orderDate: "2026-01-05", unitCost: "170", currency: "MYR" }, tech)).purchase;
    expect(ordered).toMatchObject({ estimateMinor: 18500, unitCostMinor: 17000 });
    const day = await t.owner.query("select to_char(ordered_at at time zone (select lr_time_zone()),'YYYY-MM-DD') as day from purchase_requests where id=$1", [ordered.id]);
    expect(day.rows[0].day).toBe("2026-01-05");
  });

  test("only the requester, a reviewer or finance sees the estimate", async () => {
    const asked = (await ask({ description: "Private estimate", estimatedCost: "20", currency: "MYR" })).purchase;
    const seen = (user: string, finance = false, review = false) => sharedPurchase(asked, user, true, finance, true, review).estimateMinor;
    expect(seen(asked.requesterId!)).toBe(2000);
    expect(seen(randomUUID())).toBeNull();
    expect(seen(randomUUID(), true)).toBe(2000);
    expect(seen(randomUUID(), false, true)).toBe(2000);
  });
});
