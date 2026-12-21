import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CONDITIONS, PRESENCES, weeklyFunctionalKey } from "@/lib/domain/condition";
import { attention } from "@/lib/server/reports/attention";
import { listInventory } from "@/lib/server/assets/inventory";
import { buildWeekReport } from "@/lib/server/reports/reports";
import { addLab, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

// The current condition of an item is the newer of its latest weekly result and its latest assessment.
// These tests go in through /api/mutate and read back through the same list readers the screens use.
type One = { item: { id: string; tag: string; version: number } };
type Opened = { inspection: { id: string } };

let t: TestDb;
let opt: Record<string, string>;
const W1 = "2026-10-02";
const W2 = "2026-10-09";

beforeAll(async () => {
  t = await openTestDb("lr3_condition");
  await itemsExistSince(t, "2026-01-01");
  opt = Object.fromEntries((await t.owner.query("select id, seed_key from ref_options where seed_key is not null")).rows.map((row: { id: string; seed_key: string }) => [row.seed_key, row.id]));
});
afterAll(async () => t.close());

const fresh = async (name: string) => (await addLab(t, name)).lab.id;
const make = (labId: string, name: string, extra: Record<string, unknown> = {}) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...extra });
const open = (labId: string, weekEnding: string) => mutate<Opened>(t.db, t.admin, "inspection.open", { labId, weekEnding });
const observe = (inspectionId: string, itemId: string, groups: unknown[]) => mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId, groups });
const result = (condition: string, presence = "present", quantity = 1) => ({ quantity, presence, condition });
const assess = (itemId: string, key: string, extra: Record<string, unknown> = {}) =>
  mutate(t.db, t.admin, "assessment.create", { itemId, groups: [{ quantity: 1, functionalConditionId: opt[key] }], ...extra });
const rowOf = async (labId: string, itemId: string) => (await listInventory(t.db, t.admin, { labId, limit: 100 })).items.find((row) => row.id === itemId)!;
const maintenance = async (labId: string) => (await listInventory(t.db, t.admin, { labId, needsMaintenance: true, limit: 100 })).items.map((row) => row.id);
const notWorkingLine = async () => (await attention(t.db, t.admin)).find((line) => line.key === "not_working")?.count ?? 0;

describe("the current condition", () => {
  test("a weekly not-working result reaches Inventory and Maintenance", async () => {
    const lab = await fresh("Weekly Reach");
    const pc = await make(lab, "Weekly PC");
    expect((await rowOf(lab, pc.item.id)).condition).toBeNull();
    expect(await maintenance(lab)).not.toContain(pc.item.id);

    const { inspection } = await open(lab, W1);
    await observe(inspection.id, pc.item.id, [result("not_working")]);

    const row = await rowOf(lab, pc.item.id);
    expect(row.assessment).toBeNull();
    expect(row.condition).toMatchObject({ source: "weekly", label: "the weekly check", matchesPool: true, groups: [{ quantity: 1, functionalKey: "functional_condition.not_working" }] });
    expect(await maintenance(lab)).toContain(pc.item.id);
  });

  test("a newer assessment overrides an older weekly result", async () => {
    const lab = await fresh("Assessment Newer");
    const pc = await make(lab, "Overridden PC");
    const { inspection } = await open(lab, W1);
    await observe(inspection.id, pc.item.id, [result("not_working")]);
    expect(await maintenance(lab)).toContain(pc.item.id);

    await assess(pc.item.id, "functional_condition.working");
    const row = await rowOf(lab, pc.item.id);
    expect(row.condition?.source).toBe("assessment");
    expect(row.condition?.label).toBe(`assessment A-${(await t.owner.query("select number from assessments where item_id = $1", [pc.item.id])).rows[0].number}`);
    expect(row.condition?.groups).toEqual([{ quantity: 1, functionalKey: "functional_condition.working" }]);
    expect(await maintenance(lab)).not.toContain(pc.item.id);
  });

  test("a weekly result newer than the assessment decides instead", async () => {
    const lab = await fresh("Weekly Newer");
    const pc = await make(lab, "Newer weekly PC");
    await assess(pc.item.id, "functional_condition.working", { assessedAt: new Date(Date.now() - 86_400_000).toISOString() });
    const { inspection } = await open(lab, W1);
    await observe(inspection.id, pc.item.id, [result("needs_repair")]);
    const row = await rowOf(lab, pc.item.id);
    expect(row.condition).toMatchObject({ source: "weekly", groups: [{ quantity: 1, functionalKey: "functional_condition.partially_working" }] });
    expect(await maintenance(lab)).toContain(pc.item.id);
  });

  test("an untouched week never becomes the current condition", async () => {
    const lab = await fresh("Untouched Week");
    const pc = await make(lab, "Carried PC");
    const first = await open(lab, W1);
    const stayed = await make(lab, "Stays weekly");
    await observe(first.inspection.id, pc.item.id, [result("working")]);
    await observe(first.inspection.id, stayed.item.id, [result("working")]);
    const recorded = (await t.owner.query("select checked_at from observations where item_id = $1 and not auto_carried", [stayed.item.id])).rows[0].checked_at as Date;
    // A later assessment found it not working; then a week is submitted without anyone touching the item.
    await assess(pc.item.id, "functional_condition.not_working");

    const second = await open(lab, W2);
    for (const entry of (await buildWeekReport(t.db, t.admin, lab, W2)).checklist?.items ?? []) {
      await mutate(t.db, t.admin, "inspection.answer", { inspectionId: second.inspection.id, itemKey: entry.key, result: "pass", note: null });
    }
    if ((await buildWeekReport(t.db, t.admin, lab, W2)).blockers.some((gap) => gap.step === 2)) {
      await mutate(t.db, t.admin, "inspection.declare", { inspectionId: second.inspection.id, noIncidents: true });
    }
    const version = Number((await t.owner.query("select version from inspections where id = $1", [second.inspection.id])).rows[0].version);
    await mutate(t.db, t.admin, "inspection.submit", { inspectionId: second.inspection.id, expectedVersion: version });
    expect((await t.owner.query("select count(*)::int as n from observations where item_id = $1 and auto_carried", [pc.item.id])).rows[0].n).toBe(1);

    const row = await rowOf(lab, pc.item.id);
    expect(row.condition?.source).toBe("assessment");
    expect(row.condition?.groups).toEqual([{ quantity: 1, functionalKey: "functional_condition.not_working" }]);

    // An item only the weekly check has covered keeps the date of the person's check, not the date it was carried.
    const stay = await rowOf(lab, stayed.item.id);
    expect(stay.condition?.source).toBe("weekly");
    expect(new Date(stay.condition!.at).getTime()).toBe(new Date(recorded).getTime());
  });

  test("a recount after the weekly result makes it not established", async () => {
    const lab = await fresh("Recount Lab");
    const stools = await make(lab, "Recount Stools", { tracking: "group", quantity: 5 });
    const { inspection } = await open(lab, W1);
    await observe(inspection.id, stools.item.id, [result("not_working", "present", 2), result("working", "present", 3)]);
    expect((await rowOf(lab, stools.item.id)).condition?.matchesPool).toBe(true);

    await mutate(t.db, t.admin, "item.update", { id: stools.item.id, expectedVersion: stools.item.version, name: "Recount Stools", quantity: 6 });
    const row = await rowOf(lab, stools.item.id);
    expect(row.condition?.matchesPool).toBe(false);
    // The record is still shown (and still lists the item for maintenance); it just cannot establish today's units.
    expect(row.condition?.groups).toHaveLength(2);
  });

  test("the Home count follows the current condition", async () => {
    const lab = await fresh("Home Count");
    const pc = await make(lab, "Home PC");
    const before = await notWorkingLine();
    const { inspection } = await open(lab, W1);
    await observe(inspection.id, pc.item.id, [result("not_working")]);
    expect(await notWorkingLine()).toBe(before + 1);
    expect((await attention(t.db, t.admin)).find((line) => line.key === "not_working")?.label).toBe("items with units not working in their current condition");

    await assess(pc.item.id, "functional_condition.working");
    expect(await notWorkingLine()).toBe(before);
  });

  test("the lookup is the same as weeklyFunctionalKey for every result the database allows", async () => {
    const lab = await fresh("Mapping Lab");
    const { inspection } = await open(lab, W1);
    let checked = 0;
    for (const presence of PRESENCES) {
      for (const condition of CONDITIONS) {
        if (presence === "missing" && condition !== "not_tested") continue; // the database does not allow it
        const item = await make(lab, `Map ${presence} ${condition}`);
        await observe(inspection.id, item.item.id, [result(condition, presence)]);
        const row = await rowOf(lab, item.item.id);
        // On loan and not tested says where the unit is, not how it is: such a week is not a result at all.
        if (presence === "loaned" && condition === "not_tested") expect(row.condition, `${presence} / ${condition}`).toBeNull();
        else expect(row.condition?.groups, `${presence} / ${condition}`).toEqual([{ quantity: 1, functionalKey: weeklyFunctionalKey(presence, condition) }]);
        checked++;
      }
    }
    expect(checked).toBe(PRESENCES.length * CONDITIONS.length - (CONDITIONS.length - 1));
  });

  test("a week that only records a lent unit as On loan, not tested, does not replace the assessment", async () => {
    const lab = await fresh("Lent Single");
    const scope = await make(lab, "Lent scope");
    await assess(scope.item.id, "functional_condition.working", { assessedAt: new Date(Date.now() - 86_400_000).toISOString() });
    const lent = await mutate<{ checkout: { id: string; version: number } }>(t.db, t.admin, "checkout.create", { itemId: scope.item.id, quantity: 1, recipientKind: "person", recipientName: "Ms Tan" });
    const { inspection } = await open(lab, W1);
    await observe(inspection.id, scope.item.id, [result("not_tested", "loaned")]);
    expect((await rowOf(lab, scope.item.id)).condition).toMatchObject({ source: "assessment", groups: [{ quantity: 1, functionalKey: "functional_condition.working" }] });

    // Back from the loan, it is still the working unit the assessment found.
    await mutate(t.db, t.admin, "checkout.return", { id: lent.checkout.id, expectedVersion: lent.checkout.version });
    const back = await rowOf(lab, scope.item.id);
    expect(back.checkedOut).toBe(0);
    expect(back.condition?.source).toBe("assessment");
  });

  test("a group partly on loan, not tested, is still a weekly result when the rest was looked at", async () => {
    const lab = await fresh("Lent Group");
    const kits = await make(lab, "Lent kits", { tracking: "group", quantity: 10 });
    await mutate(t.db, t.admin, "checkout.create", { itemId: kits.item.id, quantity: 4, recipientKind: "person", recipientName: "Class 4B" });
    const { inspection } = await open(lab, W1);
    await observe(inspection.id, kits.item.id, [result("working", "present", 6), result("not_tested", "loaned", 4)]);
    const row = await rowOf(lab, kits.item.id);
    expect(row.condition).toMatchObject({ source: "weekly", matchesPool: true, onLoanUnestablished: 4 });
    // Rows saved together have no fixed order among themselves.
    expect(row.condition?.groups).toHaveLength(2);
    expect(row.condition?.groups).toEqual(expect.arrayContaining([{ quantity: 6, functionalKey: "functional_condition.working" }, { quantity: 4, functionalKey: null }]));
  });

  test("the weekly side is the latest week somebody looked, whatever came after it", async () => {
    const lab = await fresh("Latest Looked");
    const pc = await make(lab, "Looked PC");
    const first = await open(lab, W1);
    await observe(first.inspection.id, pc.item.id, [result("not_working")]);
    const second = await open(lab, W2);
    await observe(second.inspection.id, pc.item.id, [result("not_tested", "loaned")]);
    // W2 says nothing about its condition, so W1's not working still stands and it is still listed for maintenance.
    expect((await rowOf(lab, pc.item.id)).condition).toMatchObject({ source: "weekly", groups: [{ quantity: 1, functionalKey: "functional_condition.not_working" }] });
    expect(await maintenance(lab)).toContain(pc.item.id);
    await observe(second.inspection.id, pc.item.id, [result("working")]);
    expect((await rowOf(lab, pc.item.id)).condition?.groups).toEqual([{ quantity: 1, functionalKey: "functional_condition.working" }]);
    expect(await maintenance(lab)).not.toContain(pc.item.id);
  });
});
