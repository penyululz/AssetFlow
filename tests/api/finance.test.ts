import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { getFinance, listReplacements } from "@/lib/server/assets/finance";
import { getItemDetail } from "@/lib/server/assets/inventory";
import { addLab, formerStaff, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let labId: string;
beforeAll(async () => {
  t = await openTestDb("lr3_finance");
  labId = (await addLab(t, "Finance")).lab.id;
});
afterAll(async () => t?.close());

const valuation = {
  originalCostMinor: 100000, currency: "myr", inServiceOn: "2020-01-01",
  depreciation: { method: "straight_line", usefulLifeMonths: 10, residualValueMinor: 10000 },
};
const replacement = { targetDate: "2027-01-01", budget: { amountMinor: 50000, currency: "MYR" } };
async function create(name: string, options = {}) {
  const { item } = await mutate<{ item: { id: string; version: number } }>(t.db, t.admin, "item.create", {
    labId, kind: "equipment", tracking: "individual", name, ...options,
  });
  return { id: item.id, expectedVersion: item.version, effectiveFrom: "2020-01-01", valuation, replacement };
}
const save = (payload: unknown, requestId?: string) =>
  mutate<{ id: string; version: number }>(t.db, t.admin, "finance.save", payload, requestId);

test("saves once, keeps historical estimates, and omits financial details from general item history", async () => {
  const first = await create("Monitor");
  const item = first.id;
  expect((await getFinance(t.db, t.admin, { item })).selected).toBeNull();
  const requestId = randomUUID();
  const saved = await save(first, requestId);
  expect(await save(first, requestId)).toEqual(saved);
  expect(saved.version).toBe(first.expectedVersion + 1);
  const second = { ...first, expectedVersion: saved.version, effectiveFrom: "2020-04-01",
    valuation: { ...valuation, originalCostMinor: 200000, currency: "SGD" } };
  const revised = await save(second);
  expect((await getFinance(t.db, t.admin, { item, asOf: "2019-12-01" })).calculation).toBeNull();
  const march = await getFinance(t.db, t.admin, { item, asOf: "2020-03-01" });
  expect(march.calculation).toMatchObject({ currency: "MYR", bookValueMinor: 82000 });
  expect(march.history).toHaveLength(2);
  const april = await getFinance(t.db, t.admin, { item, asOf: "2020-04-01" });
  expect(april.calculation).toMatchObject({ currency: "SGD", bookValueMinor: 143000 });
  expect(april.asset.version).toBe(revised.version);
  expect((await getFinance(t.db, t.admin, { item, asOf: "2020-04-01", revision: saved.version })).calculation)
    .toMatchObject({ currency: "MYR", bookValueMinor: 73000 });
  await expect(save({ ...first, expectedVersion: revised.version })).rejects.toMatchObject({ code: "VALIDATION" });
  await expect(getFinance(t.db, t.admin, { item, revision: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await getItemDetail(t.db, t.admin, item)).history.some(event => event.action === "finance.save")).toBe(false);
});

test("concurrent edits cannot overwrite one another", async () => {
  const input = await create("Switch");
  const results = await Promise.allSettled([save(input), save({ ...input, replacement: null })]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")?.reason).toMatchObject({ code: "VERSION_CONFLICT" });
  expect((await getFinance(t.db, t.admin, { item: input.id })).history).toHaveLength(1);
});

test("replacement-only plans are filtered by site and date, currencies stay separate and cleared plans stay cleared", async () => {
  const lab = (await addLab(t, "Replacement")).lab.id;
  const plan = async (name: string, currency: string | null, date: string) => {
    const input = await create(name, { labId: lab });
    return save({ ...input, valuation: null, replacement: {
      targetDate: date, budget: currency ? { currency, amountMinor: Number.MAX_SAFE_INTEGER } : null,
    } });
  };
  const first = await plan("Laptop", "myr", "2027-01-01");
  await plan("Printer", "MYR", "2027-01-02");
  await plan("Router", "sgd", "2027-01-03");
  await plan("Scanner", null, "2027-01-04");
  const list = await listReplacements(t.db, t.admin, { lab });
  expect(list.replacements.map(row => row.name)).toEqual(["Laptop", "Printer", "Router", "Scanner"]);
  expect(list.totals).toEqual([{ currency: "MYR", amountMinor: "18014398509481982" }, { currency: "SGD", amountMinor: "9007199254740991" }]);
  expect(list.unpriced).toBe(1);
  await save({ id: first.id, expectedVersion: first.version, effectiveFrom: "2021-01-01", valuation: null, replacement: null });
  const filtered = await listReplacements(t.db, t.admin, { lab, from: "2027-01-01", through: "2027-01-02" });
  expect(filtered.replacements.map(row => row.name)).toEqual(["Printer"]);
  await expect(listReplacements(t.db, t.admin, { from: "2027-01-02", through: "2027-01-01" })).rejects.toMatchObject({ code: "VALIDATION" });
});

test("archived, disposed and stock items reject saves and drop out of current plans", async () => {
  const stock = await create("Paper", { kind: "supply", tracking: undefined, quantity: 0, stockUnit: "packs" });
  await expect(save(stock)).rejects.toMatchObject({ code: "NOT_ACTIVE" });
  for (const action of ["item.archive", "item.retire"]) {
    const input = await create(action);
    const saved = await save(input);
    await mutate(t.db, t.admin, action, { id: input.id, expectedVersion: saved.version, lifecycle: "disposed", reason: "Worn out" });
    const detail = await getFinance(t.db, t.admin, { item: input.id });
    expect(detail.selected?.valuation?.originalCostMinor).toBe(100000);
    await expect(save({ ...input, expectedVersion: detail.asset.version })).rejects.toMatchObject({ code: "NOT_ACTIVE" });
    expect((await listReplacements(t.db, t.admin)).replacements.some(r => r.id === input.id)).toBe(false);
  }
});

test("invalid, incomplete and unauthorised writes never enter finance history", async () => {
  const input = await create("Camera");
  for (const invalid of [
    { expectedVersion: undefined }, { replacement: undefined }, { effectiveFrom: "9999-01-01" },
    { effectiveFrom: "2019-01-01" }, { valuation: null, replacement: null },
    { replacement: { ...replacement, targetDate: "2027-02-29" } },
    { replacement: { ...replacement, budget: { currency: "MYR", amountMinor: -1 } } },
  ]) await expect(save({ ...input, ...invalid })).rejects.toMatchObject({ code: "VALIDATION" });
  const former = await formerStaff(t, "Former operator");
  await expect(mutate(t.db, former, "finance.save", input)).rejects.toMatchObject({ status: 403 });
  await expect(getFinance(t.db, former, { item: input.id })).rejects.toMatchObject({ status: 403 });
  await expect(listReplacements(t.db, former)).rejects.toMatchObject({ status: 403 });
  expect((await getFinance(t.db, t.admin, { item: input.id })).history).toEqual([]);
});

test("a changed group quantity is flagged and never silently changes the recorded cost", async () => {
  const input = await create("Chair", { tracking: "group", quantity: 3 });
  const saved = await save(input);
  await mutate(t.db, t.admin, "item.update", { id: input.id, expectedVersion: saved.version, name: "Chair", quantity: 4 });
  const detail = await getFinance(t.db, t.admin, { item: input.id });
  expect(detail).toMatchObject({ quantityChanged: true, selected: { quantity: 3, valuation: { originalCostMinor: 100000 } } });
});
