import { afterAll, beforeAll, expect, test } from "vitest";
import { getItemDetail, listInventory } from "@/lib/server/assets/inventory";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let lab: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await openTestDb("lr3_verified");
  lab = (await addLab(t, "Verified")).lab.id;
  for (const [key, months] of [["m2", 2], ["m5", 5], ["m13", 13], ["never", null]] as const) {
    const { item } = await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", tracking: "individual", name: `Verified ${key}`, placeId: "site" });
    ids[key] = item.id;
    if (months !== null) {
      await t.owner.query("update items set last_verified_at = ((now() at time zone lr_time_zone())::date - make_interval(months => $1::int))::date - 1 where id = $2", [months, item.id]);
    }
  }
});
afterAll(async () => t.close());

const found = async (verified?: "3m" | "6m" | "12m" | "never") =>
  new Set((await listInventory(t.db, t.admin, { labId: lab, verified, limit: 100 })).items.map((item) => item.id));

test("a month filter matches items verified before the cut-off and items never verified", async () => {
  expect(await found("6m")).toEqual(new Set([ids.m13, ids.never]));
  expect(await found("12m")).toEqual(new Set([ids.m13, ids.never]));
  expect(await found("3m")).toEqual(new Set([ids.m5, ids.m13, ids.never]));
});

test("never matches only items never verified, and no filter matches all", async () => {
  expect(await found("never")).toEqual(new Set([ids.never]));
  expect((await found()).size).toBe(4);
});

test("the list carries the date and the item detail carries the audit ref", async () => {
  const page = await listInventory(t.db, t.admin, { labId: lab, limit: 100 });
  expect(page.items.find((item) => item.id === ids.never)?.lastVerifiedAt).toBeNull();
  expect(page.items.find((item) => item.id === ids.m13)?.lastVerifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const never = await getItemDetail(t.db, t.admin, ids.never!);
  expect(never.lastVerifiedRef).toBeNull();
  expect(never.lastVerifiedAuditId).toBeNull();
});
