/** Regression tests for defects reported in the code audit of 2026-10-08 (finding numbers in the test names). */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isDate } from "@/lib/domain/weeks";
import { AppError } from "@/lib/server/errors";
import { getItemDetail, listInventory } from "@/lib/server/inventory";
import { listReference } from "@/lib/server/reference";
import type { TransferOrder } from "@/lib/server/transfers";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number; quantity: number; labId: string } };
type Order = { transfer: TransferOrder };

let t: TestDb;
let labA: string;
let labB: string;
let labC: string;

beforeAll(async () => {
  t = await openTestDb("lr3_audit");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Networking")).lab.id;
  labC = (await addLab(t, "Store")).lab.id;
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
const asset = (name: string, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name, tracking: "individual", ...extra });
const group = (name: string, quantity: number, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "tool", name, tracking: "group", quantity, ...extra });
const send = (lines: unknown[]) => mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines });
const receive = (order: TransferOrder, quantity: number) =>
  mutate<Order>(t.db, t.admin, "transfer.receive", { id: order.id, expectedVersion: order.version, lines: [{ lineId: order.lines[0]!.id, quantity }] });

describe("03: a tag that an item once had stays reserved for that item", () => {
  test("after a rename the old tag cannot be given to another item, but the same item can take it back", async () => {
    const a = await asset("Renamed PC", { tag: "OLD-1" });
    const renamed = await mutate<One>(t.db, t.admin, "item.update", { id: a.item.id, expectedVersion: a.item.version, name: "Renamed PC", tag: "NEW-1" });
    const taken = await failure(asset("Other PC", { tag: "old-1" }));
    expect(taken.code).toBe("DUPLICATE_TAG");
    expect(taken.issues[0]?.message).toContain("Renamed PC");
    const b = await asset("Second PC");
    expect((await failure(mutate(t.db, t.admin, "item.update", { id: b.item.id, expectedVersion: b.item.version, name: "Second PC", tag: "OLD-1" }))).code).toBe("DUPLICATE_TAG");
    const back = await mutate<One>(t.db, t.admin, "item.update", { id: a.item.id, expectedVersion: renamed.item.version, name: "Renamed PC", tag: "OLD-1" });
    expect(back.item.tag).toBe("OLD-1");
    // and its interim tag is now reserved too
    expect((await failure(asset("Third PC", { tag: "new-1" }))).code).toBe("DUPLICATE_TAG");
  });

  test("automatic numbering never hands out a tag an item used before", async () => {
    const lab = (await addLab(t, "Tag Lab")).lab;
    const first = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "First", tracking: "individual" });
    expect(first.item.tag).toBe(`${lab.code}-E-001`);
    const moved = await mutate<One>(t.db, t.admin, "item.update", { id: first.item.id, expectedVersion: first.item.version, name: "First", tag: `${lab.code}-E-002` });
    expect(moved.item.tag).toBe(`${lab.code}-E-002`);
    const next = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Next", tracking: "individual" });
    expect(next.item.tag).toBe(`${lab.code}-E-003`);
  });
});

describe("05: a group on a transfer cannot change size", () => {
  test("the count of a whole group in transit cannot be edited; other details still can", async () => {
    const kit = await group("Transit Kit", 10);
    const sent = await send([{ itemId: kit.item.id }]);
    const during = await getItemDetail(t.db, t.admin, kit.item.id);
    const refused = await failure(mutate(t.db, t.admin, "item.update", { id: kit.item.id, expectedVersion: during.version, name: "Transit Kit", quantity: 12 }));
    expect(refused.code).toBe("IN_TRANSIT");
    const described = await mutate<One>(t.db, t.admin, "item.update", { id: kit.item.id, expectedVersion: during.version, name: "Transit Kit", quantity: 10, notes: "Blue case" });
    expect(described.item.quantity).toBe(10);
    const done = await receive(sent.transfer, 10);
    expect(done.transfer.status).toBe("received");
    expect(await getItemDetail(t.db, t.admin, kit.item.id)).toMatchObject({ labId: labB, quantity: 10 });
  });
});

describe("06: later deliveries and returns never write into the wrong lab or an inactive record", () => {
  test("if the first delivery's record has since moved away, the next delivery makes a new record in the destination lab", async () => {
    const source = await group("Moving Cutters", 10);
    const sent = await send([{ itemId: source.item.id, quantity: 6 }]);
    const first = await receive(sent.transfer, 2);
    const arrived = (await listInventory(t.db, t.admin, { labId: labB, q: "Moving Cutters" })).items[0]!;
    await mutate(t.db, t.admin, "item.transfer", { id: arrived.id, expectedVersion: arrived.version, toLabId: labC });
    await receive(first.transfer, 4);
    const inB = await listInventory(t.db, t.admin, { labId: labB, q: "Moving Cutters" });
    const inC = await listInventory(t.db, t.admin, { labId: labC, q: "Moving Cutters" });
    expect(inB.items.map((row) => row.quantity)).toEqual([4]);
    expect(inC.items.map((row) => row.quantity)).toEqual([2]);
    expect(inB.items[0]!.id).not.toBe(arrived.id);
  });

  test("a return is refused, with the reason, when the original record is no longer in the sending lab", async () => {
    const source = await group("Wandering Pliers", 10);
    const sent = await send([{ itemId: source.item.id, quantity: 4 }]);
    const rest = await getItemDetail(t.db, t.admin, source.item.id);
    await mutate(t.db, t.admin, "item.transfer", { id: source.item.id, expectedVersion: rest.version, toLabId: labC });
    const closed = await mutate<Order>(t.db, t.admin, "transfer.close", { id: sent.transfer.id, expectedVersion: sent.transfer.version, note: "Not delivered" });
    const refused = await failure(
      mutate(t.db, t.admin, "transfer.resolve", { id: closed.transfer.id, expectedVersion: closed.transfer.version, lineId: closed.transfer.lines[0]!.id, kind: "returned_to_sender", quantity: 4, note: "Back in store" }),
    );
    expect(refused.code).toBe("SOURCE_MOVED");
    expect((await getItemDetail(t.db, t.admin, source.item.id)).quantity).toBe(6);
  });
});

describe("07: units that are split off keep what describes them", () => {
  test("the new record keeps the product type, model, teaching use and specifications, and no serial number", async () => {
    const types = await listReference(t.db, t.admin, { field: "product_type" });
    const type = types.find((option) => option.seedKey === "product_type.hand_tools.screwdriver_set")!;
    const source = await group("Described Screwdrivers", 10, { productTypeId: type.id, model: "Stanley 65", teachingUse: "Year 1 practicals", serial: "LOT-77", specs: { other: "Insulated" } });
    const sent = await send([{ itemId: source.item.id, quantity: 4 }]);
    await receive(sent.transfer, 4);
    const there = (await listInventory(t.db, t.admin, { labId: labB, q: "Described Screwdrivers" })).items[0]!;
    const detail = await getItemDetail(t.db, t.admin, there.id);
    expect(detail).toMatchObject({ productTypeId: type.id, productType: "Screwdriver set", model: "Stanley 65", teachingUse: "Year 1 practicals", specs: { other: "Insulated" }, serial: null });
  });
});

describe("36: calendar dates must exist", () => {
  test("a date that JavaScript would roll over into the next month is not a date", () => {
    expect(isDate("2026-02-30")).toBe(false);
    expect(isDate("2026-13-01")).toBe(false);
    expect(isDate("2026-04-31")).toBe(false);
    expect(isDate("2028-02-29")).toBe(true);
    expect(isDate("2026-10-09")).toBe(true);
  });
});