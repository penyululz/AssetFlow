import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { getWeek } from "@/lib/server/inspections";
import { buildWeekReport, type WeekReport } from "@/lib/server/reports";
import { addLab, addUser, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string } };
const W1 = "2026-10-02";
const W2 = "2026-10-09";
const W3 = "2026-10-16";

let t: TestDb;
let tech: Actor;
let approver: Actor;
const opt: Record<string, string> = {};

beforeAll(async () => {
  t = await openTestDb("lr3_carry");
  await itemsExistSince(t, "2026-01-01"); // these tests record earlier weeks, so the equipment has to have existed then
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
  approver = await addUser(t, "approver", "Carry Approver");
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

async function site(name: string) {
  const { lab } = await addLab(t, name);
  tech = await addUser(t, "technician", `${name} Tech`, [lab.id]);
  return lab.id;
}
const open = async (labId: string, week: string) => (await mutate<{ inspection: { id: string } }>(t.db, t.admin, "inspection.open", { labId, weekEnding: week })).inspection.id;
const make = (labId: string, name: string, quantity = 1) => mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: quantity > 1 ? "group" : "individual", quantity });
const observe = (inspectionId: string, itemId: string, groups: unknown[], actor: Actor = tech) => mutate(t.db, actor, "inspection.observe", { inspectionId, itemId, groups });
const version = async (inspectionId: string) => Number((await t.owner.query("select version from inspections where id = $1", [inspectionId])).rows[0].version);
const report = (labId: string, week: string) => buildWeekReport(t.db, t.admin, labId, week);

/** Answers the checklist and says there was nothing to report when that is needed, so only step 1 decides. */
async function ready(labId: string, week: string, inspectionId: string) {
  const current = await report(labId, week);
  for (const item of current.checklist?.items ?? []) if (item.result === null) await mutate(t.db, t.admin, "inspection.answer", { inspectionId, itemKey: item.key, result: "pass", note: null });
  if (current.blockers.some((gap) => gap.step === 2)) await mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: true });
}
async function submit(labId: string, week: string, inspectionId: string) {
  await ready(labId, week, inspectionId);
  return mutate<{ revision: number }>(t.db, t.admin, "inspection.submit", { inspectionId, expectedVersion: await version(inspectionId) });
}
const stored = async (inspectionId: string) => (await t.owner.query("select snapshot from report_revisions where inspection_id = $1 order by revision desc limit 1", [inspectionId])).rows[0].snapshot as WeekReport;
const live = async (inspectionId: string, itemId: string) =>
  (await t.owner.query("select quantity, presence, condition, note, carried_from, auto_carried, checked_by, checked_at from observations where inspection_id = $1 and item_id = $2 and superseded_at is null order by created_at, id", [inspectionId, itemId])).rows;

describe("an item nobody touched carries over its last result when the week is submitted", () => {
  test("the owner's case: last week found a fault and an issue was reported; this week nothing was done, and the week can still be submitted", async () => {
    const labId = await site("Carry Lab");
    const pc = await make(labId, "Faulty PC");
    const fine = await make(labId, "Fine PC");
    const w1 = await open(labId, W1);
    await observe(w1, pc.item.id, [{ quantity: 1, presence: "present", condition: "needs_repair", note: "Fan noise" }]);
    await observe(w1, fine.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await mutate(t.db, tech, "issue.create", { itemId: pc.item.id, summary: "Fan noise", issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1, firstIdentified: "2026-09-30" });
    await submit(labId, W1, w1);
    const lastWeek = await live(w1, pc.item.id);

    const w2 = await open(labId, W2);
    const preview = await report(labId, W2);
    expect(preview.blockers.filter((gap) => gap.step === 1)).toEqual([]);
    const row = preview.rows.find((entry) => entry.item.id === pc.item.id)!;
    expect(row.current).toMatchObject({ autoCarried: true, carried: true, checkedBy: `Carry Lab Tech`, checkedAt: (await getWeek(t.db, t.admin, labId, W1)).rows.find((entry) => entry.item.id === pc.item.id)!.current!.checkedAt });
    expect(row.current!.groups[0]).toMatchObject({ condition: "needs_repair", note: "Fan noise" });
    expect(preview.availability).toMatchObject({ checkedUnits: 0, carriedUnits: 2, unknownUnits: 0, workingUnits: 1, percent: 50 });
    expect(preview.totals).toMatchObject({ working: 1, needsRepair: 1 });
    expect(preview.warnings.map((gap) => gap.message)).toContain("2 items were not checked this week. Their last result is carried over and marked as not re-checked.");
    expect(preview.summary.headline).toBe("1 of 2 units working (50%). 2 carried over from an earlier check, not re-checked.");

    await submit(labId, W2, w2);
    // Stored as previewed, and copied into the week with the date and person of the check it came from.
    const kept = (await stored(w2)).rows.find((entry) => entry.item.id === pc.item.id)!;
    expect(kept.current).toMatchObject({ autoCarried: true, checkedBy: "Carry Lab Tech" });
    const copied = await live(w2, pc.item.id);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ condition: "needs_repair", note: "Fan noise", auto_carried: true, checked_by: tech.id });
    expect(copied[0].checked_at.getTime()).toBe(lastWeek[0].checked_at.getTime());
    expect(copied[0].carried_from).not.toBeNull();
    // The rebuilt report of the submitted week still counts them as carried, not as checked.
    expect((await report(labId, W2)).availability).toMatchObject({ checkedUnits: 0, carriedUnits: 2 });
    const audit = await t.owner.query("select detail from audit_events where action = 'inspection.submit' and entity_id = $1", [w2]);
    expect(audit.rows[0].detail.carriedOver.sort()).toEqual([fine.item.tag, pc.item.tag].sort());
  });

  test("what was checked this week is kept as it is; only untouched items are carried over", async () => {
    const labId = await site("Mixed Carry Lab");
    const a = await make(labId, "Checked Again");
    const b = await make(labId, "Left Alone");
    const w1 = await open(labId, W1);
    await observe(w1, a.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await observe(w1, b.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await submit(labId, W1, w1);
    const w2 = await open(labId, W2);
    await observe(w2, a.item.id, [{ quantity: 1, presence: "present", condition: "not_working", note: "Dead now" }]);
    await submit(labId, W2, w2);
    expect(await live(w2, a.item.id)).toEqual([expect.objectContaining({ condition: "not_working", auto_carried: false, carried_from: null })]);
    expect(await live(w2, b.item.id)).toEqual([expect.objectContaining({ condition: "working", auto_carried: true })]);
    const figures = (await stored(w2)).availability;
    expect(figures).toMatchObject({ checkedUnits: 1, carriedUnits: 1, workingUnits: 1 });
  });

  test("Confirm unchanged is still a real check: it is marked confirmed, not carried over automatically", async () => {
    const labId = await site("Confirm Carry Lab");
    const pc = await make(labId, "Confirmed PC");
    const w1 = await open(labId, W1);
    await observe(w1, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    const w2 = await open(labId, W2);
    await mutate(t.db, t.admin, "inspection.confirmUnchanged", { inspectionId: w2, itemIds: [pc.item.id] });
    const row = (await report(labId, W2)).rows[0]!;
    expect(row.current).toMatchObject({ carried: true, autoCarried: false, checkedBy: "Aisyah Admin" });
    expect((await report(labId, W2)).availability).toMatchObject({ checkedUnits: 1, carriedUnits: 0 });
  });

  test("a carried result carries on into later weeks with the date of the check it really came from", async () => {
    const labId = await site("Chain Carry Lab");
    const pc = await make(labId, "Chain PC");
    const w1 = await open(labId, W1);
    await observe(w1, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    await submit(labId, W1, w1);
    const checkedAt = (await getWeek(t.db, t.admin, labId, W1)).rows[0]!.current!.checkedAt;
    await submit(labId, W2, await open(labId, W2));
    const w3 = await open(labId, W3);
    const row = (await getWeek(t.db, t.admin, labId, W3)).rows[0]!;
    expect(row.previous).toMatchObject({ weekEnding: W2, checkedAt, canConfirm: true });
    await submit(labId, W3, w3);
    expect((await stored(w3)).rows[0]!.current).toMatchObject({ autoCarried: true, checkedAt });
  });
});

describe("what still stops a week", () => {
  test("an item with no earlier result, one whose last result does not cover every unit, and one checked only in part", async () => {
    const labId = await site("Blocked Carry Lab");
    const never = await make(labId, "Never Checked");
    const half = await make(labId, "Half Group", 4);
    const part = await make(labId, "Part Group", 5);
    const w1 = await open(labId, W1);
    await observe(w1, half.item.id, [{ quantity: 2, presence: "present", condition: "working" }]);
    await observe(w1, part.item.id, [{ quantity: 5, presence: "present", condition: "working" }]);
    const w2 = await open(labId, W2);
    await observe(w2, part.item.id, [{ quantity: 2, presence: "present", condition: "working" }]);
    await ready(labId, W2, w2);
    const preview = await report(labId, W2);
    expect(preview.blockers.filter((gap) => gap.step === 1).map((gap) => gap.message).sort()).toEqual([
      `${half.item.tag} Half Group: not checked this week, and its last result does not cover every unit, so it cannot be carried over.`,
      `${never.item.tag} Never Checked: not checked this week, and it has no earlier result to carry over.`,
      `${part.item.tag} Part Group: 3 of 5 units not checked.`,
    ].sort());
    const refused = await failure(mutate(t.db, t.admin, "inspection.submit", { inspectionId: w2, expectedVersion: await version(w2) }));
    expect(refused.code).toBe("NOT_READY");
    // nothing was carried over by the refused submission
    expect((await t.owner.query("select count(*)::int as n from observations where inspection_id = $1 and auto_carried", [w2])).rows[0].n).toBe(0);
  });

  test("a result recorded after the preview stops the submission, and nothing is carried over", async () => {
    const labId = await site("Race Carry Lab");
    const pc = await make(labId, "Race PC");
    const w1 = await open(labId, W1);
    await observe(w1, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    const w2 = await open(labId, W2);
    await ready(labId, W2, w2);
    const preview = await report(labId, W2);
    const seen = await version(w2);
    await observe(w2, pc.item.id, [{ quantity: 1, presence: "missing", condition: "not_tested" }]);
    const refused = await failure(mutate(t.db, t.admin, "inspection.submit", { inspectionId: w2, expectedVersion: seen, previewToken: preview.token }));
    expect(refused.code).toBe("VERSION_CONFLICT");
    expect(await live(w2, pc.item.id)).toEqual([expect.objectContaining({ presence: "missing", auto_carried: false })]);
  });

  test("a week returned for changes and submitted again does not carry anything twice", async () => {
    const labId = await site("Return Carry Lab");
    const pc = await make(labId, "Returned PC");
    const w1 = await open(labId, W1);
    await observe(w1, pc.item.id, [{ quantity: 1, presence: "present", condition: "working" }]);
    const w2 = await open(labId, W2);
    await submit(labId, W2, w2);
    await mutate(t.db, approver, "inspection.review", { inspectionId: w2, expectedVersion: await version(w2), decision: "returned", comment: "Look again" });
    await submit(labId, W2, w2);
    expect(await live(w2, pc.item.id)).toHaveLength(1);
    expect((await stored(w2)).rows[0]!.current).toMatchObject({ autoCarried: true });
  });
});
