import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { fridayOnOrAfter as weekOf_, nextFriday as weekAfter_, todayIn as today_ } from "@/lib/domain/weeks";
import { buildWeekReport, getRevision, reportHistory, reviewQueue } from "@/lib/server/reports";
import { listReference } from "@/lib/server/reference";
import type { Actor } from "@/lib/server/auth";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number } };
type Opened = { inspection: { id: string; version: number } };

let t: TestDb;
let lab: string;
let tech: Actor;
let approver: Actor;
let pc: string;
let inspectionId: string;
// The reporting week in progress today. (It was a fixed date once, and the tests stopped passing the day that week ended.)
const W = weekOf_(today_());
const NEXT = weekAfter_(W);

beforeAll(async () => {
  t = await openTestDb("lr3_flow");
  lab = (await addLab(t, "Electronics")).lab.id;
  tech = await addUser(t, "technician", "Flow Tech", [lab]);
  approver = await addUser(t, "approver", "Flow Approver");
  pc = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Flow PC", tracking: "individual" })).item.id;
  inspectionId = (await mutate<Opened>(t.db, tech, "inspection.open", { labId: lab, weekEnding: W })).inspection.id;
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
const report = () => buildWeekReport(t.db, tech, lab, W);
const version = async () => (await report()).inspection!.version;
const submit = async (actor = tech) => mutate<{ revision: number }>(t.db, actor, "inspection.submit", { inspectionId, expectedVersion: await version() });
const review = async (actor: Actor, decision: string, comment?: string) => mutate(t.db, actor, "inspection.review", { inspectionId, expectedVersion: await version(), decision, comment });

describe("preview and submission use the same checks", () => {
  test("an untouched week lists what is missing, step by step, and cannot be submitted", async () => {
    await mutate(t.db, t.admin, "checklist.saveTemplate", { name: "Weekly lab checklist", labId: null, items: [{ text: "Fire extinguisher in date" }, { text: "Benches clear" }, { text: "Spare fuses stocked", required: false }] });
    const preview = await report();
    expect(preview.blockers.map((gap) => gap.step).sort()).toEqual([1, 2, 3, 3]);
    expect(preview.availability).toMatchObject({ percent: null, eligibleUnits: 1, unknownUnits: 1 });
    expect(preview.summary.status).toBe("UNAVAILABLE");
    const refused = await failure(submit());
    expect(refused.code).toBe("NOT_READY");
    expect(refused.issues).toHaveLength(4);
  });

  test("a failed check needs a note; an honest report with an open problem can still be submitted", async () => {
    await mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: pc, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "No power" }] });
    const types = await listReference(t.db, t.admin, { field: "issue_types" });
    await mutate(t.db, tech, "issue.create", { itemId: pc, summary: "Does not power on", issueTypeIds: [types.find((o) => o.seedKey === "issue_types.power_issue")!.id], affectedQuantity: 1, firstIdentified: today_() });
    await mutate(t.db, tech, "inspection.answer", { inspectionId, itemKey: "c1", result: "pass" });
    expect((await failure(mutate(t.db, tech, "inspection.answer", { inspectionId, itemKey: "c2", result: "fail" }))).issues[0]?.path).toBe("note");
    await mutate(t.db, tech, "inspection.answer", { inspectionId, itemKey: "c2", result: "fail", note: "Bench 3 covered in boxes" });
    expect((await failure(mutate(t.db, tech, "inspection.answer", { inspectionId, itemKey: "c9", result: "pass" }))).status).toBe(400);
    const preview = await report();
    expect(preview.blockers).toEqual([]); // the open issue is reported, not hidden, and does not block
    expect(preview.issues[0]).toMatchObject({ summary: "Does not power on", ageDays: Math.round((Date.parse(W) - Date.parse(today_())) / 86_400_000) }); // from the day it was noticed to the end of the week
    expect(preview.availability).toMatchObject({ percent: 0, workingUnits: 0, checkedUnits: 1 });
    expect(preview.summary.status).toBe("CRITICAL");
    expect(preview.checklist!.items.map((item) => item.result)).toEqual(["pass", "fail", null]);
    const done = await submit();
    expect(done.revision).toBe(1);
    // once submitted, the week cannot be edited
    expect((await failure(mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: pc, groups: [{ quantity: 1, presence: "present", condition: "working" }] }))).code).toBe("INSPECTION_LOCKED");
    expect((await failure(submit())).code).toBe("ALREADY_SUBMITTED");
  });
});

describe("scenario R: review", () => {
  test("only reviewers decide, never on their own submission; returning needs a comment; stale decisions are refused", async () => {
    expect((await reviewQueue(t.db, approver)).map((entry) => entry.inspectionId)).toContain(inspectionId);
    expect((await failure(review(tech, "approved"))).status).toBe(403);
    expect((await failure(review(approver, "returned"))).issues[0]?.path).toBe("comment");
    const stale = await failure(mutate(t.db, approver, "inspection.review", { inspectionId, expectedVersion: 1, decision: "approved" }));
    expect(stale.code).toBe("VERSION_CONFLICT");
    await review(approver, "returned", "Say which bench and when it will be cleared");
    expect((await report()).inspection!.status).toBe("returned");
    expect(await reviewQueue(t.db, approver)).toEqual([]);
  });

  test("a returned week is corrected and resubmitted as revision 2; both revisions and both decisions are kept", async () => {
    await mutate(t.db, tech, "inspection.answer", { inspectionId, itemKey: "c2", result: "fail", note: "Bench 3 covered in boxes, to be cleared by 12-Oct" });
    expect((await submit()).revision).toBe(2);
    await review(approver, "approved", "Thanks");
    const history = (await reportHistory(t.db, approver, lab)).filter((entry) => entry.inspectionId === inspectionId);
    expect(history.map((entry) => [entry.revision, entry.decision, entry.reviewer])).toEqual([[2, "approved", "Flow Approver"], [1, "returned", "Flow Approver"]]);
    const first = await getRevision(t.db, approver, inspectionId, 1);
    expect(first.report.checklist!.items[1]!.note).toBe("Bench 3 covered in boxes");
    expect((await failure(review(approver, "approved"))).code).toBe("NOT_SUBMITTED");
    // a week's revisions are asked for by week, not picked out of a capped list of every week
    expect((await reportHistory(t.db, approver, lab, { weekEnding: W })).map((entry) => entry.revision)).toEqual([2, 1]);
    expect(await reportHistory(t.db, approver, lab, { weekEnding: NEXT })).toEqual([]);
  });

  test("a person who submits a week cannot approve it, even as an administrator", async () => {
    const other = (await addLab(t, "Self Review Lab")).lab.id;
    const opened = await mutate<Opened>(t.db, t.admin, "inspection.open", { labId: other, weekEnding: W });
    await mutate(t.db, t.admin, "inspection.declare", { inspectionId: opened.inspection.id, noIncidents: true });
    for (const key of ["c1", "c2"]) await mutate(t.db, t.admin, "inspection.answer", { inspectionId: opened.inspection.id, itemKey: key, result: "pass" });
    const current = (await buildWeekReport(t.db, t.admin, other, W)).inspection!.version;
    await mutate(t.db, t.admin, "inspection.submit", { inspectionId: opened.inspection.id, expectedVersion: current });
    const after = (await buildWeekReport(t.db, t.admin, other, W)).inspection!.version;
    const own = await failure(mutate(t.db, t.admin, "inspection.review", { inspectionId: opened.inspection.id, expectedVersion: after, decision: "approved" }));
    expect(own.code).toBe("SELF_REVIEW");
  });
});

describe("scenarios Q and S: a stored report never changes", () => {
  test("changing the checklist, repairing the item and renaming it afterwards leave the approved report exactly as it was", async () => {
    const before = JSON.stringify((await getRevision(t.db, approver, inspectionId, 2)).report);
    // Q: the checklist is rewritten
    await mutate(t.db, t.admin, "checklist.saveTemplate", { name: "Weekly lab checklist", labId: null, items: [{ text: "Completely different question" }] });
    // S: the equipment is repaired the following week and the issue resolved
    const next = await mutate<Opened>(t.db, tech, "inspection.open", { labId: lab, weekEnding: NEXT });
    await mutate(t.db, tech, "inspection.observe", { inspectionId: next.inspection.id, itemId: pc, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
    const detail = (await t.owner.query("select version from items where id = $1", [pc])).rows[0];
    await mutate(t.db, t.admin, "item.update", { id: pc, expectedVersion: detail.version, name: "Renamed Flow PC" });
    const issue = (await t.owner.query("select id, version from issues where item_id = $1", [pc])).rows[0];
    await mutate(t.db, tech, "issue.resolve", { id: issue.id, expectedVersion: issue.version, quantity: 1, note: "New power supply" });

    const stored = await getRevision(t.db, approver, inspectionId, 2);
    expect(JSON.stringify(stored.report)).toBe(before);
    expect(stored.report.rows[0]!.item.name).toBe("Flow PC");
    expect(stored.report.issues[0]).toMatchObject({ summary: "Does not power on", ageDays: Math.round((Date.parse(W) - Date.parse(today_())) / 86_400_000) });
    expect(stored.report.checklist).toMatchObject({ version: 1 });
    expect(stored.report.checklist!.items.map((item) => item.text)).toEqual(["Fire extinguisher in date", "Benches clear", "Spare fuses stocked"]);
    // the new week uses the new checklist and sees the repaired state
    const live = await buildWeekReport(t.db, tech, lab, NEXT);
    expect(live.checklist!.items.map((item) => item.text)).toEqual(["Completely different question"]);
    expect(live.availability.percent).toBe(100);
    expect(live.issues).toEqual([]);
  });

  test("the database refuses to alter or delete a stored revision", async () => {
    await expect(t.owner.query("update report_revisions set snapshot = '{}'::jsonb")).rejects.toThrow();
    await expect(t.owner.query("delete from report_revisions")).rejects.toThrow();
  });

  test("a technician outside the lab cannot read its reports", async () => {
    const outsider = await addUser(t, "technician", "Flow Outsider", [(await addLab(t, "Elsewhere")).lab.id]);
    expect((await failure(getRevision(t.db, outsider, inspectionId, 2))).status).toBe(403);
    expect((await reportHistory(t.db, outsider)).some((entry) => entry.inspectionId === inspectionId)).toBe(false);
  });
});
