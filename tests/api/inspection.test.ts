import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fridayOnOrAfter, isFriday, previousFriday, weekLabel } from "@/lib/domain/weeks";
import { getWeek } from "@/lib/server/inspections/inspections";
import { buildWeekReport } from "@/lib/server/reports/reports";
import { addLab, failure, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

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

describe("unit-count revision on weekly results", () => {
  test("a weekly result records which unit count it describes", async () => {
    // A site of its own, so that no other test's unchecked items stop the week from being submitted.
    const own = (await addLab(t, "Revision Lab")).lab.id;
    const group = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Revision Stools", tracking: "group", quantity: 5 });
    const first = await open(W1, own);
    await observe(first.inspection.id, group.item.id, [{ quantity: 5, presence: "present", condition: "working" }]);
    const revisionOf = async (inspectionId: string) =>
      (await t.owner.query("select o.pool_revision as stamped, i.pool_revision as current, o.auto_carried from observations o join items i on i.id = o.item_id where o.inspection_id = $1 and o.item_id = $2 and o.superseded_at is null", [inspectionId, group.item.id])).rows;
    const recorded = await revisionOf(first.inspection.id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].stamped).toBe(recorded[0].current);

    // A recount changes the unit count, so the item's revision moves on; the old result keeps the revision it described.
    await mutate(t.db, t.admin, "item.update", { id: group.item.id, expectedVersion: group.item.version, name: "Revision Stools", quantity: 6 });
    const moved = Number((await t.owner.query("select pool_revision from items where id = $1", [group.item.id])).rows[0].pool_revision);
    expect(moved).toBeGreaterThan(Number(recorded[0].stamped));

    // An untouched week is submitted: the carried-over row copies the source row's revision, not the item's new one.
    const second = await open(W2, own);
    const checklist = (await buildWeekReport(t.db, t.admin, own, W2)).checklist;
    for (const entry of checklist?.items ?? []) await mutate(t.db, t.admin, "inspection.answer", { inspectionId: second.inspection.id, itemKey: entry.key, result: "pass", note: null });
    const preview = await buildWeekReport(t.db, t.admin, own, W2);
    if (preview.blockers.some((gap) => gap.step === 2)) await mutate(t.db, t.admin, "inspection.declare", { inspectionId: second.inspection.id, noIncidents: true });
    const version = Number((await t.owner.query("select version from inspections where id = $1", [second.inspection.id])).rows[0].version);
    await mutate(t.db, t.admin, "inspection.submit", { inspectionId: second.inspection.id, expectedVersion: version });
    const carried = await revisionOf(second.inspection.id);
    expect(carried).toHaveLength(1);
    expect(carried[0].auto_carried).toBe(true);
    expect(carried[0].stamped).toBe(recorded[0].stamped);
    expect(carried[0].stamped).not.toBe(carried[0].current);
  });
});

describe("what Confirm unchanged may copy", () => {
  const optionId = async (seedKey: string) => (await t.owner.query("select id from ref_options where seed_key = $1", [seedKey])).rows[0].id as string;
  const confirm = (inspectionId: string, itemId: string) => mutate(t.db, t.admin, "inspection.confirmUnchanged", { inspectionId, itemIds: [itemId] });

  test("an assessment newer than last week's result stops it being confirmed unchanged", async () => {
    const own = (await addLab(t, "Newer Assessment Lab")).lab.id;
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Reassessed PC", tracking: "individual" });
    const kept = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Assessed Earlier PC", tracking: "individual" });
    // An assessment made before the weekly check does not stop it.
    await mutate(t.db, t.admin, "assessment.create", { itemId: kept.item.id, assessedAt: new Date(Date.now() - 86_400_000).toISOString(), groups: [{ quantity: 1, functionalConditionId: await optionId("functional_condition.working") }] });
    const first = await open(W1, own);
    await observe(first.inspection.id, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await observe(first.inspection.id, kept.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await mutate(t.db, t.admin, "assessment.create", { itemId: pc.item.id, groups: [{ quantity: 1, functionalConditionId: await optionId("functional_condition.not_working") }] });
    const number = (await t.owner.query("select number from assessments where item_id = $1", [pc.item.id])).rows[0].number;

    const second = await open(W2, own);
    const rowFor = async (id: string) => (await getWeek(t.db, t.admin, own, W2)).rows.find((row) => row.item.id === id)!;
    const row = await rowFor(pc.item.id);
    expect(row.previous).toMatchObject({ canConfirm: false, newerAssessment: { ref: `A-${number}` }, loanChanged: false });
    expect((await rowFor(kept.item.id)).previous).toMatchObject({ canConfirm: true, newerAssessment: null });

    const refused = await failure(confirm(second.inspection.id, pc.item.id));
    expect(refused).toMatchObject({ status: 409, code: "NEWER_ASSESSMENT" });
    expect(refused.message).toBe(`${pc.item.tag}: An assessment is newer than last week's result. Record what you find now.`);
    // Nothing was copied, and the assessment still decides.
    expect((await rowFor(pc.item.id)).current).toBeNull();
    await confirm(second.inspection.id, kept.item.id);
    expect((await rowFor(kept.item.id)).current).toMatchObject({ carried: true });
  });

  test("a result cannot be confirmed once the number checked out has changed", async () => {
    const own = (await addLab(t, "Loan Changed Lab")).lab.id;
    const kits = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Changed Kits", tracking: "group", quantity: 4 });
    const first = await open(W1, own);
    await observe(first.inspection.id, kits.item.id, [{ quantity: 4, presence: "present", condition: "working" }]);
    const second = await open(W2, own);
    const rowFor = async () => (await getWeek(t.db, t.admin, own, W2)).rows.find((row) => row.item.id === kits.item.id)!;
    expect((await rowFor()).previous).toMatchObject({ canConfirm: true, loanChanged: false });

    const lent = await mutate<{ checkout: { id: string; version: number } }>(t.db, t.admin, "checkout.create", { itemId: kits.item.id, quantity: 1, recipientKind: "person", recipientName: "Class 4B" });
    expect((await rowFor()).previous).toMatchObject({ canConfirm: false, loanChanged: true });
    const refused = await failure(confirm(second.inspection.id, kits.item.id));
    expect(refused).toMatchObject({ status: 409, code: "LOAN_CHANGED" });
    expect(refused.message).toBe(`${kits.item.tag}: The number checked out has changed since this result. Record what you find now.`);

    // Back to what the result recorded: it can be confirmed again.
    await mutate(t.db, t.admin, "checkout.return", { id: lent.checkout.id, expectedVersion: lent.checkout.version });
    expect((await rowFor()).previous).toMatchObject({ canConfirm: true, loanChanged: false });
    await confirm(second.inspection.id, kits.item.id);
  });

  test("a confirmed result records the item's unit-count revision as it is now", async () => {
    const own = (await addLab(t, "Confirm Revision Lab")).lab.id;
    const stools = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Confirm Stools", tracking: "group", quantity: 5 });
    const first = await open(W1, own);
    await observe(first.inspection.id, stools.item.id, [{ quantity: 5, presence: "present", condition: "working" }]);
    // Recounted up and back down: the same number of units, but a later revision.
    const updated = await mutate<One>(t.db, t.admin, "item.update", { id: stools.item.id, expectedVersion: stools.item.version, name: "Confirm Stools", quantity: 6 });
    await mutate(t.db, t.admin, "item.update", { id: stools.item.id, expectedVersion: updated.item.version, name: "Confirm Stools", quantity: 5 });
    const second = await open(W2, own);
    await confirm(second.inspection.id, stools.item.id);
    const stamped = await t.owner.query(
      "select o.pool_revision as stamped, i.pool_revision as current from observations o join items i on i.id = o.item_id where o.inspection_id = $1 and o.item_id = $2 and o.superseded_at is null",
      [second.inspection.id, stools.item.id],
    );
    expect(stamped.rows).toHaveLength(1);
    expect(stamped.rows[0].stamped).toBe(stamped.rows[0].current);
    const earlier = await t.owner.query("select pool_revision from observations where inspection_id = $1 and item_id = $2", [first.inspection.id, stools.item.id]);
    expect(stamped.rows[0].stamped).not.toBe(earlier.rows[0].pool_revision);
  });
});

describe("units out in the week view", () => {
  test("the week view says how many units of each item are checked out", async () => {
    const own = (await addLab(t, "Loan Lab")).lab.id;
    const group = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Loan Kits", tracking: "group", quantity: 6 });
    const single = await mutate<One>(t.db, t.admin, "item.create", { labId: own, kind: "equipment", name: "Loan Scope", tracking: "individual" });
    await open(W1, own);
    const rowFor = async (id: string) => (await getWeek(t.db, t.admin, own, W1)).rows.find((row) => row.item.id === id)!;
    expect((await rowFor(group.item.id)).checkedOut).toBe(0);
    const handed = await mutate<{ checkout: { id: string; version: number } }>(t.db, t.admin, "checkout.create", { itemId: group.item.id, quantity: 4, recipientKind: "person", recipientName: "Class 4B" });
    await mutate(t.db, t.admin, "checkout.create", { itemId: group.item.id, quantity: 1, recipientKind: "person", recipientName: "Class 4C" });
    expect((await rowFor(group.item.id)).checkedOut).toBe(5);
    expect((await rowFor(single.item.id)).checkedOut).toBe(0);
    await mutate(t.db, t.admin, "checkout.return", { id: handed.checkout.id, expectedVersion: handed.checkout.version, quantity: 3 });
    expect((await rowFor(group.item.id)).checkedOut).toBe(2);
  });
});

describe("which items a week covers", () => {

  test("an item from another lab cannot be recorded in this lab's week", async () => {
    const elsewhere = await mutate<One>(t.db, t.admin, "item.create", { labId: other, kind: "equipment", name: "Other Lab PC", tracking: "individual" });
    const { inspection } = await open(W1);
    expect((await failure(observe(inspection.id, elsewhere.item.id, [{ quantity: 1, presence: "present", condition: "working" }]))).status).toBe(400);
  });
});
