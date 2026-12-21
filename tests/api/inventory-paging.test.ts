import { afterAll, beforeAll, expect, test } from "vitest";
import { listInventory, type InventoryQuery } from "@/lib/server/assets/inventory";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

// Paging through the inventory a few rows at a time must give exactly the full list, in the same order, for
// every sort and with filters that look at the latest assessment: nothing missed, nothing shown twice.
let t: TestDb;
let labs: string[];
let notWorking: string;

beforeAll(async () => {
  t = await openTestDb("lr3_paging");
  labs = [(await addLab(t, "Paging A")).lab.id, (await addLab(t, "Paging B")).lab.id];
  notWorking = (await t.owner.query("select id from ref_options where seed_key = 'functional_condition.not_working'")).rows[0].id;
  const names = ["Router", "amplifier", "Desktop", "Router", "Laptop", "desktop", "Zener tester", "Bench supply", "Laptop"];
  for (const [n, name] of names.entries()) {
    const { item } = await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", {
      labId: labs[n % 2], kind: "equipment", tracking: "individual", name, placeId: "site",
    });
    if (n % 3 === 0) await mutate(t.db, t.admin, "assessment.create", { itemId: item.id, groups: [{ quantity: 1, functionalConditionId: notWorking }] });
  }
});
afterAll(async () => t.close());

async function pageThrough(query: InventoryQuery) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 20; guard++) {
    const page = await listInventory(t.db, t.admin, { ...query, limit: 2, cursor });
    ids.push(...page.items.map((item) => item.id));
    if (!page.nextCursor) return ids;
    cursor = page.nextCursor;
  }
  throw new Error("paging did not end");
}

test.each<[string, InventoryQuery]>([
  ["newest", {}],
  ["tag", { sort: "tag" }],
  ["name", { sort: "name" }],
  ["updated", { sort: "updated" }],
  ["one site", { labId: undefined, sort: "name" }],
  ["a search", { q: "router", sort: "tag" }],
  ["not working (latest assessment)", { conditions: [] }],
  ["needs maintenance", { needsMaintenance: true, sort: "name" }],
])("paging gives the whole list in order: %s", async (_label, given) => {
  const query: InventoryQuery = { ...given };
  if (_label === "one site") query.labId = labs[1];
  if (_label.startsWith("not working")) query.conditions = [notWorking];
  const whole = await listInventory(t.db, t.admin, { ...query, limit: 100 });
  const paged = await pageThrough(query);
  expect(paged).toEqual(whole.items.map((item) => item.id));
  expect(new Set(paged).size).toBe(paged.length);
  expect(paged.length).toBe(whole.total);
  expect(whole.total).toBeGreaterThan(0);
});

test("each page carries the full details of its items, the latest assessment included", async () => {
  const page = await listInventory(t.db, t.admin, { conditions: [notWorking], limit: 2 });
  for (const item of page.items) {
    expect(item.labCode).toMatch(/^L\d+$/);
    expect(item.assessment?.groups[0]?.functionalKey).toBe("functional_condition.not_working");
  }
});

test("search finds an item by any of its six fields, with long and with short search words", async () => {
  const { item } = await mutate<{ item: { id: string; tag: string } }>(t.db, t.admin, "item.create", {
    labId: labs[0], kind: "equipment", tracking: "individual", name: "Quokka analyser", placeId: "site",
  });
  await t.owner.query(
    "update items set serial = 'XQ-998877', model = 'Zeta-5', ip_address = '10.9.8.7', anydesk_id = '123 456 789' where id = $1",
    [item.id],
  );
  const finds = async (q: string) => (await listInventory(t.db, t.admin, { q, limit: 100 })).items.some((row) => row.id === item.id);
  for (const q of ["quokka", "ANALY", item.tag.slice(-5), "998877", "zeta-5", "9.8.7", "456 78", "xq", "q-", "5"]) {
    expect(await finds(q), q).toBe(true);
  }
  expect(await finds("zeta-6")).toBe(false);
  // Wildcard characters are looked for as written, not as wildcards.
  expect(await finds("Zeta_5")).toBe(false);
  expect(await finds("%%%")).toBe(false);
});
