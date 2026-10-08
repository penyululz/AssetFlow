import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { getItemDetail, listInventory } from "@/lib/server/inventory";
import { listMovements } from "@/lib/server/stock";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type Item = { id: string; tag: string; name: string; version: number; quantity: number; labId: string };
type One = { item: Item };

let t: TestDb;
let lab1: string;
let lab2: string;

beforeAll(async () => {
  t = await openTestDb("lr3_stock");
  lab1 = (await addLab(t, "Electronics")).lab.id;
  lab2 = (await addLab(t, "Networking")).lab.id;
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
const supply = (name: string, quantity: number, labId = lab1) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "supply", name, quantity, stockUnit: "boxes" });
const ledgerSum = async (itemId: string) =>
  Number((await t.owner.query("select coalesce(sum(delta), 0) n from stock_movements where item_id = $1", [itemId])).rows[0].n);

describe("stock ledger", () => {
  test("a new supply starts with an opening movement equal to its quantity", async () => {
    const { item } = await supply("Gloves", 12);
    const moves = await listMovements(t.db, t.admin, item.id);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ kind: "opening", delta: 12, balanceAfter: 12, actor: "Aisyah Admin" });
  });

  test("receive and use change the balance and the ledger always adds up to it", async () => {
    const { item } = await supply("Paper", 5);
    const received = await mutate<One>(t.db, t.admin, "stock.receive", { itemId: item.id, quantity: 20, note: "Delivery note 881" });
    expect(received.item.quantity).toBe(25);
    const used = await mutate<One>(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 7, note: "Week 41 practicals" });
    expect(used.item.quantity).toBe(18);
    expect(await ledgerSum(item.id)).toBe(18);
    const moves = await listMovements(t.db, t.admin, item.id);
    expect(moves.map((m) => [m.kind, m.delta, m.balanceAfter])).toEqual([["use", -7, 18], ["receive", 20, 25], ["opening", 5, 5]]);
    expect(moves[1]!.note).toBe("Delivery note 881");
  });

  test("using more than the balance is refused with the reason and changes nothing", async () => {
    const { item } = await supply("Solder", 3);
    const error = await failure(mutate(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 4 }));
    expect(error.status).toBe(409);
    expect(error.code).toBe("INSUFFICIENT_STOCK");
    expect(error.message).toBe("Only 3 boxes are in stock. You cannot use 4.");
    expect((await getItemDetail(t.db, t.admin, item.id)).quantity).toBe(3);
    expect(await ledgerSum(item.id)).toBe(3);
  });

  test("a retried movement is applied once", async () => {
    const { item } = await supply("Cable ties", 10);
    const requestId = randomUUID();
    await mutate(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 2 }, requestId);
    const again = await mutate<One>(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 2 }, requestId);
    expect(again.item.quantity).toBe(8);
    expect(await ledgerSum(item.id)).toBe(8);
  });

  test("two people using the last units at the same moment cannot overdraw", async () => {
    const { item } = await supply("Fuses", 5);
    const results = await Promise.allSettled([
      mutate(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 4 }),
      mutate(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 4 }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await getItemDetail(t.db, t.admin, item.id)).quantity).toBe(1);
    expect(await ledgerSum(item.id)).toBe(1);
  });

  test("a count correction needs a reason and records the difference", async () => {
    const { item } = await supply("Markers", 30);
    const missing = await failure(mutate(t.db, t.admin, "stock.adjust", { itemId: item.id, countedQuantity: 26 }));
    expect(missing.issues[0]?.path).toBe("note");
    const adjusted = await mutate<One>(t.db, t.admin, "stock.adjust", { itemId: item.id, countedQuantity: 26, note: "Stock count 08-Oct" });
    expect(adjusted.item.quantity).toBe(26);
    const moves = await listMovements(t.db, t.admin, item.id);
    expect(moves[0]).toMatchObject({ kind: "adjust", delta: -4, balanceAfter: 26, note: "Stock count 08-Oct" });
  });

  test("quantities must be whole and above zero; equipment has no stock movements", async () => {
    const { item } = await supply("Tape", 2);
    expect((await failure(mutate(t.db, t.admin, "stock.receive", { itemId: item.id, quantity: 0 }))).status).toBe(400);
    expect((await failure(mutate(t.db, t.admin, "stock.use", { itemId: item.id, quantity: 1.5 }))).status).toBe(400);
    const asset = await mutate<One>(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Projector", tracking: "individual" });
    const error = await failure(mutate(t.db, t.admin, "stock.receive", { itemId: asset.item.id, quantity: 1 }));
    expect(error.code).toBe("NOT_STOCK");
  });

  test("technicians move stock only in their labs; approvers not at all; history is scoped too", async () => {
    const { item } = await supply("Other lab stock", 9, lab2);
    const tech = await addUser(t, "technician", "Stock Tech", [lab1]);
    const approver = await addUser(t, "approver", "Stock Approver");
    expect((await failure(mutate(t.db, tech, "stock.use", { itemId: item.id, quantity: 1 }))).status).toBe(403);
    expect((await failure(listMovements(t.db, tech, item.id))).status).toBe(403);
    expect((await failure(mutate(t.db, approver, "stock.receive", { itemId: item.id, quantity: 1 }))).status).toBe(403);
    expect(await listMovements(t.db, approver, item.id)).toHaveLength(1);
  });

  test("ledger rows cannot be changed or removed by the application", async () => {
    const { sql } = await import("drizzle-orm");
    await expect(t.db.execute(sql`update stock_movements set delta = 999`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from stock_movements`)).rejects.toThrow();
  });
});

describe("item.batchCreate", () => {
  const rows = (n: number, extra: (i: number) => Record<string, unknown> = () => ({})) => Array.from({ length: n }, (_, i) => extra(i));

  test("creates many individual assets with shared details and sequential tags, all in one save", async () => {
    const lab = (await addLab(t, "Batch Lab")).lab;
    const result = await mutate<{ items: Item[] }>(t.db, t.admin, "item.batchCreate", {
      labId: lab.id, kind: "equipment", name: "Workstation", model: "OptiPlex 7010", specs: { ram: "16 GB" },
      rows: rows(25, (i) => ({ serial: `SN-${i + 1}` })),
    });
    expect(result.items).toHaveLength(25);
    expect(result.items[0]!.tag).toBe(`${lab.code}-E-001`);
    expect(result.items[24]!.tag).toBe(`${lab.code}-E-025`);
    const detail = await getItemDetail(t.db, t.admin, result.items[3]!.id);
    expect(detail).toMatchObject({ model: "OptiPlex 7010", serial: "SN-4", specs: { ram: "16 GB" }, quantity: 1 });
    expect((await listInventory(t.db, t.admin, { labId: lab.id })).total).toBe(25);
  });

  test("a row left without a serial stays without one: nothing is invented", async () => {
    const result = await mutate<{ items: Item[] }>(t.db, t.admin, "item.batchCreate", { labId: lab1, kind: "tool", name: "Multimeter", rows: rows(2) });
    expect((await getItemDetail(t.db, t.admin, result.items[0]!.id)).serial).toBeNull();
  });

  test("one bad row rejects the whole batch and names every failing row", async () => {
    await mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Existing", tracking: "individual", tag: "TAKEN-1" });
    const before = (await listInventory(t.db, t.admin, { labId: lab1 })).total;
    const error = await failure(
      mutate(t.db, t.admin, "item.batchCreate", {
        labId: lab1, kind: "equipment", name: "Monitor",
        rows: [{ tag: "NEW-1" }, { tag: "taken-1" }, { ipAddress: "10.0.0.999" }, { tag: "new-1" }],
      }),
    );
    expect(error.status).toBe(400);
    expect(error.issues).toEqual([
      { path: "ipAddress", message: "IP address must be IPv4 or IPv6.", row: 2 },
      { path: "tag", message: "Tag new-1 is used twice in this batch.", row: 3 },
      { path: "tag", message: "Tag taken-1 is already used by Existing in Electronics.", row: 1 },
    ]);
    expect((await listInventory(t.db, t.admin, { labId: lab1 })).total).toBe(before);
    expect(Number((await t.owner.query("select count(*) n from item_names where normalized = 'monitor'")).rows[0].n)).toBe(0);
  });

  test("needs 2 to 100 rows; supplies are not batch-created; a retry creates nothing new", async () => {
    expect((await failure(mutate(t.db, t.admin, "item.batchCreate", { labId: lab1, kind: "equipment", name: "One", rows: rows(1) }))).status).toBe(400);
    expect((await failure(mutate(t.db, t.admin, "item.batchCreate", { labId: lab1, kind: "equipment", name: "Many", rows: rows(101) }))).status).toBe(400);
    expect((await failure(mutate(t.db, t.admin, "item.batchCreate", { labId: lab1, kind: "supply", name: "Paper", rows: rows(2) }))).status).toBe(400);
    const requestId = randomUUID();
    const payload = { labId: lab2, kind: "equipment", name: "Retry Batch", rows: rows(3) };
    const first = await mutate<{ items: Item[] }>(t.db, t.admin, "item.batchCreate", payload, requestId);
    const second = await mutate<{ items: Item[] }>(t.db, t.admin, "item.batchCreate", payload, requestId);
    expect(second.items.map((i) => i.id)).toEqual(first.items.map((i) => i.id));
    expect(Number((await t.owner.query("select count(*) n from items i join item_names n on n.id = i.name_id where n.normalized = 'retry batch'")).rows[0].n)).toBe(3);
  });

  test("a changed payload under the same request ID is rejected", async () => {
    const requestId = randomUUID();
    await mutate(t.db, t.admin, "item.batchCreate", { labId: lab2, kind: "tool", name: "Changed Batch", rows: rows(2) }, requestId);
    const error = await failure(mutate(t.db, t.admin, "item.batchCreate", { labId: lab2, kind: "tool", name: "Changed Batch", rows: rows(3) }, requestId));
    expect(error.code).toBe("MUTATION_CHANGED");
  });
});

describe("item.transfer", () => {
  test("moves an item to another lab, keeps its tag and identity, and records the transfer", async () => {
    const made = await mutate<One>(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Oscilloscope", tracking: "individual" });
    const moved = await mutate<One>(t.db, t.admin, "item.transfer", { id: made.item.id, expectedVersion: made.item.version, toLabId: lab2, note: "Needed for Year 2" });
    expect(moved.item).toMatchObject({ id: made.item.id, tag: made.item.tag, labId: lab2 });
    const detail = await getItemDetail(t.db, t.admin, made.item.id);
    expect(detail.history[0]).toMatchObject({ action: "item.transfer" });
    const row = (await t.owner.query("select from_lab_id, to_lab_id, note from transfers where item_id = $1", [made.item.id])).rows[0];
    expect(row).toEqual({ from_lab_id: lab1, to_lab_id: lab2, note: "Needed for Year 2" });
    expect((await listInventory(t.db, t.admin, { labId: lab1, q: made.item.tag })).total).toBe(0);
  });

  test("a technician needs both labs; the same lab, a stale version and an archived lab are refused", async () => {
    const made = await mutate<One>(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Crimper", tracking: "individual" });
    const oneLab = await addUser(t, "technician", "One Lab Tech", [lab1]);
    const bothLabs = await addUser(t, "technician", "Two Lab Tech", [lab1, lab2]);
    expect((await failure(mutate(t.db, oneLab, "item.transfer", { id: made.item.id, expectedVersion: made.item.version, toLabId: lab2 }))).status).toBe(403);
    expect((await failure(mutate(t.db, bothLabs, "item.transfer", { id: made.item.id, expectedVersion: made.item.version, toLabId: lab1 }))).status).toBe(400);
    expect((await failure(mutate(t.db, bothLabs, "item.transfer", { id: made.item.id, expectedVersion: made.item.version + 5, toLabId: lab2 }))).code).toBe("VERSION_CONFLICT");
    const closed = (await addLab(t, "Closed Lab")).lab.id;
    await mutate(t.db, t.admin, "lab.archive", { id: closed });
    expect((await failure(mutate(t.db, t.admin, "item.transfer", { id: made.item.id, expectedVersion: made.item.version, toLabId: closed }))).status).toBe(400);
    const ok = await mutate<One>(t.db, bothLabs, "item.transfer", { id: made.item.id, expectedVersion: made.item.version, toLabId: lab2 });
    expect(ok.item.labId).toBe(lab2);
  });

  test("a transfer never changes how many items the organisation owns", async () => {
    const count = async () => Number((await t.owner.query("select count(*) n from items")).rows[0].n);
    const made = await mutate<One>(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Counted", tracking: "individual" });
    const before = await count();
    await mutate(t.db, t.admin, "item.transfer", { id: made.item.id, expectedVersion: made.item.version, toLabId: lab2 });
    expect(await count()).toBe(before);
  });
});
