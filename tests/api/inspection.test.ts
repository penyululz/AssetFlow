import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fridayOnOrAfter, isFriday, previousFriday, weekLabel } from "@/lib/domain/weeks";
import { AppError } from "@/lib/server/errors";
import { getWeek } from "@/lib/server/inspections";
import { addLab, addUser, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number } };
type Opened = { inspection: { id: string; ref: string; status: string; weekEnding: string } };

let t: TestDb;
let lab: { id: string; code: string };
let other: string;
const W1 = "2026-10-02";
const W2 = "2026-10-09";
const W3 = "2026-10-16";

beforeAll(async () => {
  t = await openTestDb("lr3_inspect");
  await itemsExistSince(t, "2026-01-01"); // these tests record earlier weeks, so the equipment has to have existed then
  lab = (await addLab(t, "Electronics")).lab;
  other = (await addLab(t, "Networking")).lab.id;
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
const open = (weekEnding: string, labId = lab.id) => mutate<Opened>(t.db, t.admin, "inspection.open", { labId, weekEnding });
const observe = (inspectionId: string, itemId: string, groups: unknown[], actor = t.admin) =>
  mutate(t.db, actor, "inspection.observe", { inspectionId, itemId, groups });
const rowOf = async (weekEnding: string, itemId: string) => (await getWeek(t.db, t.admin, lab.id, weekEnding)).rows.find((row) => row.item.id === itemId)!;

describe("reporting weeks", () => {
  test("weeks end on Friday in Malaysia time", () => {
    expect(isFriday("2026-10-09")).toBe(true);
    expect(isFriday("2026-10-08")).toBe(false);
    expect(fridayOnOrAfter("2026-10-08")).toBe("2026-10-09");
    expect(fridayOnOrAfter("2026-10-09")).toBe("2026-10-09");
    expect(fridayOnOrAfter("2026-10-10")).toBe("2026-10-16");
    expect(previousFriday("2026-10-09")).toBe("2026-10-02");
  });
  test("the label uses the ISO week and week-year of the Friday, including across New Year", () => {
    expect(weekLabel("L2", "2026-10-09")).toBe("L2-2026-W41");
    expect(weekLabel("L2", "2027-01-01")).toBe("L2-2026-W53");
    expect(weekLabel("L2", "2027-01-08")).toBe("L2-2027-W01");
    expect(weekLabel("L2", "2021-01-01")).toBe("L2-2020-W53");
  });
});

describe("opening a week", () => {
  test("one inspection per lab and Friday; opening again returns the same one", async () => {
    const first = await open(W1);
    const again = await open(W1);
    expect(again.inspection.id).toBe(first.inspection.id);
    expect(first.inspection).toMatchObject({ ref: `${lab.code}-2026-W40`, status: "draft", weekEnding: W1 });
    expect((await failure(open("2026-10-08"))).issues[0]?.path).toBe("weekEnding");
  });

  test("a new week lists the lab's equipment and tools as not checked; supplies are not inspected", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Desk PC", tracking: "individual" });
    await mutate(t.db, t.admin, "item.create", { labId: lab.id, kind: "supply", name: "Paper", quantity: 5, stockUnit: "reams" });
    const week = await getWeek(t.db, t.admin, lab.id, W1);
    expect(week.rows.some((row) => row.item.kind === "supply")).toBe(false);
    const row = week.rows.find((entry) => entry.item.id === pc.item.id)!;
    expect(row).toMatchObject({ current: null, previous: null, uncheckedQuantity: 1 });
    expect(week.progress).toMatchObject({ checkedUnits: 0 });
  });
});

describe("scenario J: 25 workstations in condition groups", () => {
  test("19 working + 2 no power + 3 no display + 1 needs a battery is 25 units, not 4 and not 29", async () => {
    const group = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Workstation", tracking: "group", quantity: 25 });
    const { inspection } = await open(W1);
    await observe(inspection.id, group.item.id, [
      { quantity: 19, presence: "present", condition: "working" },
      { quantity: 2, presence: "present", condition: "not_working", note: "No power" },
      { quantity: 3, presence: "present", condition: "not_working", note: "No display" },
      { quantity: 1, presence: "present", condition: "needs_repair", note: "CMOS battery" },
    ]);
    const row = await rowOf(W1, group.item.id);
    expect(row.current!.groups).toHaveLength(4);
    expect(row.current!.groups.reduce((sum, g) => sum + g.quantity, 0)).toBe(25);
    expect(row.uncheckedQuantity).toBe(0);
    const week = await getWeek(t.db, t.admin, lab.id, W1);
    expect(week.totals).toMatchObject({ working: 19, notWorking: 5, needsRepair: 1 });
  });

  test("groups that add up to more than the item's quantity are rejected; fewer leaves the rest unchecked", async () => {
    const group = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "tool", name: "Screwdriver", tracking: "group", quantity: 10 });
    const { inspection } = await open(W1);
    const over = await failure(observe(inspection.id, group.item.id, [{ quantity: 8, presence: "present", condition: "working" }, { quantity: 3, presence: "missing", condition: "not_tested" }]));
    expect(over.status).toBe(400);
    expect(over.message).toBe("These groups add up to 11, but there are only 10.");
    await observe(inspection.id, group.item.id, [{ quantity: 6, presence: "present", condition: "working" }]);
    expect((await rowOf(W1, group.item.id)).uncheckedQuantity).toBe(4);
  });

  test("presence and condition are separate, and a missing unit cannot also be reported as tested", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Missing PC", tracking: "individual" });
    const { inspection } = await open(W1);
    const error = await failure(observe(inspection.id, pc.item.id, [{ quantity: 1, presence: "missing", condition: "working" }]));
    expect(error.issues[0]).toMatchObject({ path: "condition", row: 0 });
    await observe(inspection.id, pc.item.id, [{ quantity: 1, presence: "missing", condition: "not_tested" }]);
    await observe(inspection.id, pc.item.id, [{ quantity: 1, presence: "loaned", condition: "working" }]);
    const row = await rowOf(W1, pc.item.id);
    expect(row.current!.groups).toEqual([expect.objectContaining({ presence: "loaned", condition: "working", quantity: 1 })]);
    // the replaced entry is kept, not erased
    const kept = await t.owner.query("select count(*) n from observations where item_id = $1 and superseded_at is not null", [pc.item.id]);
    expect(Number(kept.rows[0].n)).toBe(1);
  });

  test("an individual asset has exactly one unit and one group", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Single PC", tracking: "individual" });
    const { inspection } = await open(W1);
    expect((await failure(observe(inspection.id, pc.item.id, [{ quantity: 2, presence: "present", condition: "working" }]))).status).toBe(400);
    expect((await failure(observe(inspection.id, pc.item.id, []))).status).toBe(400);
  });
});

describe("carry-forward", () => {
  test("last week's result is shown as not checked this week, with its original date, until confirmed", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Carry PC", tracking: "individual" });
    const first = await open(W1);
    await observe(first.inspection.id, pc.item.id, [{ quantity: 1, presence: "present", condition: "needs_repair", note: "Fan noise" }]);
    const checkedAt = (await rowOf(W1, pc.item.id)).current!.checkedAt;

    await open(W2);
    const carried = await rowOf(W2, pc.item.id);
    expect(carried.current).toBeNull();
    expect(carried.uncheckedQuantity).toBe(1);
    expect(carried.previous).toMatchObject({ weekEnding: W1, checkedAt, canConfirm: true });
    expect(carried.previous!.groups[0]).toMatchObject({ condition: "needs_repair", note: "Fan noise" });
    expect((await getWeek(t.db, t.admin, lab.id, W2)).progress.checkedUnits).toBe(0);
  });

  test("Confirm unchanged records a real check this week and remembers what it was copied from", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Confirm PC", tracking: "individual" });
    const first = await open(W1);
    await observe(first.inspection.id, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    const before = (await rowOf(W1, pc.item.id)).current!.checkedAt;
    const second = await open(W2);
    await mutate(t.db, t.admin, "inspection.confirmUnchanged", { inspectionId: second.inspection.id, itemIds: [pc.item.id] });
    const now = await rowOf(W2, pc.item.id);
    expect(now.current).toMatchObject({ carried: true });
    expect(now.current!.groups[0]).toMatchObject({ presence: "present", condition: "working" });
    expect(new Date(now.current!.checkedAt).getTime()).toBeGreaterThanOrEqual(new Date(before).getTime());
    // week 1 itself is untouched
    expect((await rowOf(W1, pc.item.id)).current!.checkedAt).toBe(before);
  });

  test("Confirm unchanged is refused when there is nothing complete to confirm", async () => {
    const fresh = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Never Checked", tracking: "individual" });
    const partial = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "tool", name: "Half Checked", tracking: "group", quantity: 4 });
    const first = await open(W1);
    await observe(first.inspection.id, partial.item.id, [{ quantity: 2, presence: "present", condition: "working" }]);
    const second = await open(W2);
    expect((await rowOf(W2, partial.item.id)).previous!.canConfirm).toBe(false);
    for (const id of [fresh.item.id, partial.item.id]) {
      const error = await failure(mutate(t.db, t.admin, "inspection.confirmUnchanged", { inspectionId: second.inspection.id, itemIds: [id] }));
      expect(error.code).toBe("NOTHING_TO_CONFIRM");
    }
  });

  test("a skipped week still carries the last real result and its date", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Skip PC", tracking: "individual" });
    const first = await open(W1);
    await observe(first.inspection.id, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await open(W3);
    expect((await rowOf(W3, pc.item.id)).previous).toMatchObject({ weekEnding: W1 });
  });
});

describe("who can inspect", () => {
  test("a technician inspects only assigned labs and cannot read another lab's week; an approver reads but cannot record", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Scoped PC", tracking: "individual" });
    const { inspection } = await open(W1);
    const mine = await addUser(t, "technician", "Inspector Ina", [lab.id]);
    const theirs = await addUser(t, "technician", "Outsider Omar", [other]);
    const approver = await addUser(t, "approver", "Reader Rahim");
    const group = [{ quantity: 1, presence: "present", condition: "working" }];
    await observe(inspection.id, pc.item.id, group, mine);
    expect((await rowOf(W1, pc.item.id)).current!.checkedBy).toBe("Inspector Ina");
    expect((await failure(observe(inspection.id, pc.item.id, group, theirs))).status).toBe(403);
    expect((await failure(getWeek(t.db, theirs, lab.id, W1))).status).toBe(403);
    expect((await failure(observe(inspection.id, pc.item.id, group, approver))).status).toBe(403);
    expect((await getWeek(t.db, approver, lab.id, W1)).rows.length).toBeGreaterThan(0);
    expect((await failure(mutate(t.db, theirs, "inspection.open", { labId: lab.id, weekEnding: W3 }))).status).toBe(403);
  });

  test("an item from another lab cannot be recorded in this lab's week", async () => {
    const elsewhere = await mutate<One>(t.db, t.admin, "item.create", { labId: other, kind: "equipment", name: "Other Lab PC", tracking: "individual" });
    const { inspection } = await open(W1);
    expect((await failure(observe(inspection.id, elsewhere.item.id, [{ quantity: 1, presence: "present", condition: "working" }]))).status).toBe(400);
  });
});
