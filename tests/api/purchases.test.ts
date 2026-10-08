import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { listPurchases, type Purchase } from "@/lib/server/purchases";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type Saved = { purchase: Purchase };
let t: TestDb;
let lab: string;
let tech: Actor;
let approver: Actor;
let outsider: Actor;
let paper: string;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const ask = (payload: Record<string, unknown>, actor: Actor = tech) => mutate<Saved>(t.db, actor, "purchase.request", { labId: lab, quantity: 1, ...payload });
const step = (action: string, from: Purchase, payload: Record<string, unknown>, actor: Actor, requestId?: string) =>
  mutate<Saved>(t.db, actor, `purchase.${action}`, { id: from.id, expectedVersion: from.version, ...payload }, requestId);
const stock = async () => (await t.owner.query("select quantity, (select coalesce(sum(delta), 0)::int from stock_movements where item_id = $1) as ledger from items where id = $1", [paper])).rows[0];

beforeAll(async () => {
  t = await openTestDb("lr3_purchase");
  lab = (await addLab(t, "Electronics")).lab.id;
  tech = await addUser(t, "technician", "Buying Tech", [lab]);
  approver = await addUser(t, "approver", "Buying Approver");
  outsider = await addUser(t, "technician", "Buying Outsider", [(await addLab(t, "Elsewhere")).lab.id]);
  paper = (await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "supply", name: "Solder wire", quantity: 4, stockUnit: "reels" })).item.id;
});
afterAll(async () => t.close());

describe("a purchase request goes through asking, deciding, ordering and receiving", () => {
  test("part approval, an order, and deliveries in parts that are added to stock exactly once", async () => {
    const asked = (await ask({ description: "Solder wire 0.8 mm", itemId: paper, quantity: 20, reason: "Term 2 practicals", neededBy: "2099-02-01" })).purchase;
    expect(asked).toMatchObject({ ref: "PR-00001", status: "requested", unit: "reels", requester: "Buying Tech", outstanding: 0 });

    // who may decide
    expect((await failure(step("decide", asked, { decision: "approved" }, tech))).status).toBe(403);
    expect((await failure(step("decide", asked, { decision: "rejected" }, approver))).issues[0]?.path).toBe("note");
    expect((await failure(step("decide", asked, { decision: "approved", approvedQuantity: 25 }, approver))).issues[0]?.path).toBe("approvedQuantity");
    expect((await failure(step("decide", asked, { decision: "approved", approvedQuantity: 12 }, approver))).issues[0]?.path).toBe("note"); // fewer needs a reason
    expect((await failure(step("order", asked, { supplier: "RS" }, tech))).code).toBe("NOT_APPROVED");
    const approved = (await step("decide", asked, { decision: "approved", approvedQuantity: 12, note: "Budget covers 12 this term" }, approver)).purchase;
    expect(approved).toMatchObject({ status: "approved", approvedQuantity: 12, decidedBy: "Buying Approver", outstanding: 12 });
    expect((await failure(step("decide", approved, { decision: "rejected", note: "Changed my mind" }, approver))).code).toBe("ALREADY_DECIDED");
    expect((await failure(step("receive", approved, { quantity: 1 }, tech))).code).toBe("NOT_ORDERED");

    const ordered = (await step("order", approved, { supplier: "RS Components", orderReference: "PO-4471", expectedDate: "2020-01-15", unitCost: "45.90", currency: "myr" }, tech)).purchase;
    expect(ordered).toMatchObject({ status: "ordered", supplier: "RS Components", unitCostMinor: 4590, currency: "MYR", owner: "Buying Tech", late: true });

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
    expect(done.receipts.map((receipt) => [receipt.quantity, receipt.addedToStock, receipt.receivedBy])).toEqual([[5, true, "Buying Tech"], [7, true, "Buying Tech"]]);
    expect(await stock()).toEqual({ quantity: 16, ledger: 16 });
    expect((await failure(step("receive", done, { quantity: 1 }, tech))).code).toBe("NOT_ORDERED");
    expect((await failure(step("cancel", done, { note: "Too late" }, tech))).code).toBe("ALREADY_CLOSED");
  });

  test("nobody decides their own request; a rejection is final; cancelling keeps what was delivered", async () => {
    const own = (await ask({ description: "Label printer" }, t.admin)).purchase;
    expect((await failure(step("decide", own, { decision: "approved" }, t.admin))).code).toBe("OWN_REQUEST");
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

  test("validation, visibility and the open list", async () => {
    expect((await failure(ask({ description: "" }))).issues[0]?.path).toBe("description");
    expect((await failure(ask({ description: "X", quantity: 0 }))).issues[0]?.path).toBe("quantity");
    expect((await failure(ask({ description: "X" }, outsider))).status).toBe(403);
    const otherSupply = (await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Not a supply", tracking: "individual" })).item.id;
    expect((await failure(ask({ description: "X", itemId: otherSupply }))).issues[0]?.path).toBe("itemId");
    await ask({ description: "Still waiting" });
    expect(await listPurchases(t.db, outsider, {})).toEqual([]);
    const open = await listPurchases(t.db, tech, { open: true });
    expect(open.map((entry) => entry.description)).toEqual(["Still waiting"]);
    const all = await listPurchases(t.db, tech, {});
    expect(all[0]!.description).toBe("Still waiting"); // open first
    expect(all.length).toBe(5);
  });
});
