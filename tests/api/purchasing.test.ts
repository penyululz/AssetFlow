import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";
import { listSuppliers, type Supplier } from "@/lib/server/purchasing/suppliers";
import { listPurchases, type Purchase } from "@/lib/server/purchasing/purchases";
import { getItemDetail, listInventory } from "@/lib/server/assets/inventory";

let t: TestDb;
let labId: string;
beforeAll(async () => {
  t = await openTestDb("lr3_purchasing");
  labId = (await addLab(t, "Workshop")).lab.id;
});
afterAll(async () => t.close());

const save = async (payload: object) => (await mutate<{ supplier: Supplier }>(t.db, t.admin, "supplier.save", payload)).supplier;
const step = async (action: string, payload: object, key?: string) =>
  (await mutate<{ purchase: Purchase }>(t.db, t.admin, "purchase." + action, payload, key)).purchase;
const ref = (entry: { id: string; version: number }) => ({ id: entry.id, expectedVersion: entry.version });
async function approved(quantity = 1, itemId?: string) {
  const request = await step("request", { labId, description: "Multimeter", quantity, itemId });
  return step("decide", { ...ref(request), decision: "approved" });
}

test("saved suppliers are versioned and original order names survive renaming and deactivation", async () => {
  const supplier = await save({ name: " KL   Trade ", phone: "123" });
  expect((await failure(save({ name: "kl trade" }))).code).toBe("VALIDATION");
  const order = await step("order", { ...ref(await approved()), supplierId: supplier.id, supplier: "Wrong" });
  const changed = await save({ ...ref(supplier), name: "New supplier", active: false });
  expect((await failure(save({ ...ref(supplier), name: "Old", active: true }))).code).toBe("VERSION_CONFLICT");
  expect((await listPurchases(t.db, t.admin, { ids: [order.id] }))[0]).toMatchObject({ supplier: "KL Trade", supplierId: supplier.id });
  const next = await approved();
  expect((await failure(step("order", { ...ref(next), supplierId: supplier.id }))).code).toBe("VALIDATION");
  await save({ ...ref(changed), name: changed.name, active: true });
  expect(await listSuppliers(t.db)).toMatchObject([{ name: changed.name, active: true }]);
  expect(await step("order", { ...ref(next), supplier: "One off" })).toMatchObject({ supplierId: null, supplier: "One off" });
});

const warranty = { provider: "Factory", start: "2026-01-02", end: "2027-01-02", reference: "A1", notes: "Carry in" };
const detail = (id: string) => getItemDetail(t.db, t.admin, id);
const change = (input: object) => mutate(t.db, t.admin, "item.acquisition", input);
const create = async (input: object) => (await mutate<{ item: { id: string; version: number } }>(t.db, t.admin, "item.create", { labId, ...input })).item;

test("delivery is atomic, retry-safe and keeps the original tags after relabelling or deletion", async () => {
  const order = await step("order", { ...ref(await approved(3)), supplier: "Shop", unitCost: "45.90", currency: "myr", orderReference: "PO-10" });
  const registration = { kind: "tool", name: "Meter", warranty, purchaseDate: "2026-01-02", rows: [{ tag: "TEST-01", serial: "A" }, { assetNumber: "B" }] };
  const payload = { ...ref(order), quantity: 2, invoiceNumber: "I-10", registration };
  expect((await failure(step("receive", { ...payload, quantity: 1 }))).code).toBe("VALIDATION");
  expect((await failure(step("receive", { ...payload, registration: { ...registration, rows: [{ tag: "Bad" }, { tag: "bad" }] } }))).code).toBe("VALIDATION");
  // The auto-assigned tag on row 1 clashes with the explicit tag on row 2 only after the insert.
  const code = (await t.owner.query("select code from labs where id = $1", [labId])).rows[0].code;
  const lateFailure = { ...registration, rows: [{}, { tag: `${code}-T-001` }] };
  expect((await failure(step("receive", { ...payload, registration: lateFailure }))).code).toBe("DUPLICATE_TAG");
  expect((await listInventory(t.db, t.admin, { labId })).total).toBe(0);
  expect((await listPurchases(t.db, t.admin, { ids: [order.id] }))[0]).toMatchObject({ receipts: [], outstanding: 3 });
  const key = randomUUID();
  const first = await step("receive", payload, key);
  expect(await step("receive", payload, key)).toEqual(first);
  expect(first).toMatchObject({ outstanding: 1, status: "partly_received" });
  expect((await listInventory(t.db, t.admin, { labId })).total).toBe(2);
  const [a, b] = first.receipts[0]!.registered;
  const item = await detail(a!.id!);
  expect(item).toMatchObject({ tag: "TEST-01", serial: "A", warranty, purchaseDate: "2026-01-02",
    purchase: { requestId: order.id, ref: order.ref, supplier: "Shop", invoiceNumber: "I-10", orderReference: "PO-10", unitCostMinor: 4590, currency: "MYR" } });
  expect(await detail(b!.id!)).toMatchObject({ assetNumber: "B", warranty });
  expect((await failure(change({ ...ref(item), purchase: { supplier: "Rewrite" } }))).code).toBe("RECEIPT_LINKED");
  await change({ ...ref(item), warranty: {} });
  expect((await detail(item.id)).warranty.end).toBeNull();
  expect((await detail(b!.id!)).warranty.end).toBe(warranty.end);
  await mutate(t.db, t.admin, "item.update", { ...ref(await detail(item.id)), name: "Meter", tag: "NEW" });
  await mutate(t.db, t.admin, "item.archive", { id: b!.id });
  await mutate(t.db, t.admin, "item.delete", ref(await detail(b!.id!)));
  const last = await step("receive", { ...ref(first), quantity: 1, invoiceNumber: "I-11" });
  expect(last.receipts[0]!.registered).toEqual([a, { tag: b!.tag, id: null }]);
  expect(last.receipts[1]).toMatchObject({ registered: [], invoiceNumber: "I-11" });
  expect(last.status).toBe("received");
});

test("registration cannot double-count a supply and a single new item gets a tag", async () => {
  const supply = await create({ kind: "supply", stockUnit: "boxes", name: "Paper", quantity: 2 });
  const order = await step("order", { ...ref(await approved(1, supply.id)), supplier: "A" });
  const registration = { kind: "equipment", name: "Laptop", rows: [{}] };
  expect((await failure(step("receive", { ...ref(order), quantity: 1, registration }))).code).toBe("VALIDATION");
  expect((await detail(supply.id)).quantity).toBe(2);
  const other = await step("order", { ...ref(await approved()), supplier: "B" });
  const saved = await step("receive", { ...ref(other), quantity: 1, registration });
  expect(saved.receipts[0]?.registered[0]?.tag).toBeTruthy();
});

test("warranty expiry uses the workspace calendar including today and day 30, excluding supplies", async () => {
  const site = (await addLab(t, "Warranty")).lab.id;
  const dates = (await t.owner.query(`select ((now() at time zone lr_time_zone())::date + d)::text as day from unnest(array[-1,0,30,31]) d`)).rows;
  for (const [i, end] of [...dates.map(r => r.day), null].entries()) {
    const item = await create({ labId: site, kind: "tool", name: "Drill " + i, tracking: "individual" });
    await change({ ...ref(item), warranty: { end } });
    expect((await failure(change({ ...ref(item), warranty: {} }))).code).toBe("VERSION_CONFLICT");
  }
  await create({ labId: site, kind: "supply", name: "Tape", quantity: 1, stockUnit: "rolls" });
  const names = async (filter: "soon" | "expired" | "none") => (await listInventory(t.db, t.admin, { labId: site, warranty: filter })).items.map(i => i.name).sort();
  expect(await names("soon")).toEqual(["Drill 1", "Drill 2"]);
  expect(await names("expired")).toEqual(["Drill 0"]);
  expect(await names("none")).toEqual(["Drill 4"]);
});

test("manual facts survive a group split, including a zero price", async () => {
  const group = await create({ kind: "tool", name: "Hand tools", tracking: "group", quantity: 4 });
  expect((await failure(change({ ...ref(group), warranty: { ...warranty, end: "2020-01-01" } }))).code).toBe("VALIDATION");
  await change({ ...ref(group), purchase: { supplier: "Gift", unitCost: "0", currency: "myr" }, warranty });
  const site = (await addLab(t, "Destination")).lab.id;
  const { transfer } = await mutate<{ transfer: { id: string; version: number; lines: { id: string }[] } }>(t.db, t.admin, "transfer.dispatch",
    { fromLabId: labId, toLabId: site, lines: [{ itemId: group.id, quantity: 2 }] });
  await mutate(t.db, t.admin, "transfer.receive", { ...ref(transfer), lines: [{ lineId: transfer.lines[0]!.id, quantity: 2 }] });
  const split = (await listInventory(t.db, t.admin, { labId: site })).items[0]!;
  expect(await detail(split.id)).toMatchObject({ warranty, purchase: { unitCostMinor: 0, currency: "MYR", supplier: "Gift" } });
});
