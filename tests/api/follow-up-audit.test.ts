/**
 * The failure scenarios of the follow-up code audit (R01 to R12), reproduced against a real database.
 * Races are made deterministic by holding a row lock from a second connection while the request runs.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fridayOnOrAfter as weekOf_, nextFriday as weekAfter_, todayIn as today_ } from "@/lib/domain/weeks";
import { changePassword, hashPassword, signIn, type Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { issueSummary, listIssues, page } from "@/lib/server/issues";
import { buildWeekReport, listChecklistTemplates } from "@/lib/server/reports";
import { randomUUID } from "node:crypto";
import { addLab, addUser, itemsExistSince, mutate, openTestDb, TEST_PASSWORD, type TestDb } from "../helpers/testdb";

type One = { item: { id: string } };
type Opened = { inspection: { id: string } };
let t: TestDb;
let labA: string;
let labB: string;
let tech: Actor;
let tech2: Actor;
let bench: string;
// The reporting week in progress today. (It was a fixed date once, and the tests stopped passing the day that week ended.)
const W = weekOf_(today_());

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const option = async (key: string) => (await t.owner.query("select id from ref_options where seed_key = $1", [key])).rows[0].id as string;
const saveChecklist = (items: string[], labId: string | null = null) =>
  mutate<{ template: { id: string } }>(t.db, t.admin, "checklist.saveTemplate", { name: "Weekly lab checklist", labId, items: items.map((text) => ({ text })) });

/** Runs `during` while another connection holds a lock on one row, then lets that connection change the row and commit. */
async function whileLocked<T>(lock: string, id: string, during: () => Promise<T>, thenChange: string, values: unknown[], holdMs = 2500): Promise<T | AppError> {
  const client = await t.owner.connect();
  try {
    await client.query("begin");
    await client.query(lock, [id]);
    const pending = during().catch((error: unknown) => {
      if (error instanceof AppError) return error;
      throw error;
    });
    await wait(holdMs);
    await client.query(thenChange, values);
    await client.query("commit");
    return await pending;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  t = await openTestDb("lr3_followup");
  await itemsExistSince(t, "2026-01-01");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  tech = await addUser(t, "technician", "Audit Tech", [labA]);
  tech2 = await addUser(t, "technician", "Audit Second", [labA]);
  bench = (await mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name: "Bench supply", tracking: "group", quantity: 10 })).item.id;
});
afterAll(async () => t.close());

describe("R01: an answer belongs to the checklist version that was on screen", () => {
  test("answering after the checklist was replaced is refused, and nothing is pinned or saved", async () => {
    const first = await saveChecklist(["Fire extinguisher in date", "Benches clear"]);
    const inspectionId = (await mutate<Opened>(t.db, tech, "inspection.open", { labId: labA, weekEnding: W })).inspection.id;
    expect((await buildWeekReport(t.db, tech, labA, W)).checklist!.templateId).toBe(first.template.id);
    const second = await saveChecklist(["Gas taps closed", "Benches clear"]);

    const refused = await failure(mutate(t.db, tech, "inspection.answer", { inspectionId, templateId: first.template.id, itemKey: "c1", expectedVersion: 0, result: "pass" }));
    expect(refused).toMatchObject({ status: 409, code: "CHECKLIST_CHANGED" });
    expect((await t.owner.query("select checklist_template_id from inspections where id = $1", [inspectionId])).rows[0].checklist_template_id).toBeNull();
    expect((await t.owner.query("select count(*)::int as n from checklist_responses where inspection_id = $1", [inspectionId])).rows[0].n).toBe(0);

    const shown = (await buildWeekReport(t.db, tech, labA, W)).checklist!;
    expect(shown).toMatchObject({ templateId: second.template.id });
    expect(shown.items[0]!.text).toBe("Gas taps closed");
    await mutate(t.db, tech, "inspection.answer", { inspectionId, templateId: second.template.id, itemKey: "c1", expectedVersion: 0, result: "pass" });
    expect((await failure(mutate(t.db, tech, "inspection.answer", { inspectionId, templateId: "not-an-id", itemKey: "c2", expectedVersion: 0, result: "pass" }))).issues[0]?.path).toBe("templateId");
  });
});

describe("R03: a stale screen cannot overwrite a newer answer or result", () => {
  test("checklist answers: a changed answer and a second first answer are both refused", async () => {
    const report = await buildWeekReport(t.db, tech, labA, W);
    const base = { inspectionId: report.inspection!.id, templateId: report.checklist!.templateId };
    expect(report.checklist!.items[0]).toMatchObject({ result: "pass", version: 1 });
    await mutate(t.db, tech2, "inspection.answer", { ...base, itemKey: "c1", expectedVersion: 1, result: "fail", note: "Tap 4 left open" });
    const stale = await failure(mutate(t.db, tech, "inspection.answer", { ...base, itemKey: "c1", expectedVersion: 1, result: "pass" }));
    expect(stale).toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    expect((await buildWeekReport(t.db, tech, labA, W)).checklist!.items[0]).toMatchObject({ result: "fail", note: "Tap 4 left open", version: 2, checkedBy: "Audit Second" });

    await mutate(t.db, tech, "inspection.answer", { ...base, itemKey: "c2", expectedVersion: 0, result: "pass" });
    expect((await failure(mutate(t.db, tech2, "inspection.answer", { ...base, itemKey: "c2", expectedVersion: 0, result: "na", note: "No benches" }))).code).toBe("VERSION_CONFLICT");
    // every answer, including the one that was replaced, is in the audit trail
    const trail = (await t.owner.query("select detail->>'result' as result from audit_events where action = 'inspection.answer' and entity_id = $1 and detail->>'itemKey' = 'c1' order by id", [base.inspectionId])).rows;
    expect(trail.map((row) => row.result)).toEqual(["pass", "fail"]);
  });

  test("inspection results: the result someone else recorded is kept", async () => {
    const inspectionId = (await buildWeekReport(t.db, tech, labA, W)).inspection!.id;
    const row = async () => (await buildWeekReport(t.db, tech, labA, W)).rows.find((entry) => entry.item.id === bench)!;
    expect((await row()).revision).toBe(0);
    await mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: bench, expectedRevision: 0, groups: [{ quantity: 10, presence: "present", condition: "working" }] });
    await mutate(t.db, tech2, "inspection.observe", {
      inspectionId, itemId: bench, expectedRevision: 1,
      groups: [{ quantity: 8, presence: "present", condition: "working" }, { quantity: 2, presence: "present", condition: "not_working", note: "No output" }],
    });
    const stale = await failure(mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: bench, expectedRevision: 1, groups: [{ quantity: 10, presence: "present", condition: "working" }] }));
    expect(stale).toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    const now = await row();
    expect(now.revision).toBe(3);
    expect(now.current!.groups.map((group) => [group.quantity, group.condition])).toEqual([[8, "working"], [2, "not_working"]]);
    expect((await failure(mutate(t.db, tech, "inspection.confirmUnchanged", { inspectionId, items: [{ itemId: bench, expectedRevision: 1, sourceObservationIds: [randomUUID()] }] }))).code).toBe("VERSION_CONFLICT");
    expect((await failure(mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: bench, groups: [] }))).status).toBe(400);
  });
});

describe("R02: saves to the same week at the same moment take turns", () => {
  test("two first answers and two declarations sent together all finish, with no deadlock", async () => {
    await mutate<One>(t.db, t.admin, "item.create", { labId: labB, kind: "equipment", name: "Lathe", tracking: "individual" });
    const inspectionId = (await mutate<Opened>(t.db, t.admin, "inspection.open", { labId: labB, weekEnding: W })).inspection.id;
    const templateId = (await buildWeekReport(t.db, t.admin, labB, W)).checklist!.templateId;
    for (let round = 0; round < 3; round++) {
      const results = await Promise.allSettled([
        mutate(t.db, t.admin, "inspection.answer", { inspectionId, templateId, itemKey: "c1", expectedVersion: round, result: "pass" }),
        mutate(t.db, t.admin, "inspection.answer", { inspectionId, templateId, itemKey: "c2", expectedVersion: round, result: "pass" }),
        mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: false }),
        mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: false }),
      ]);
      expect(results.map((result) => (result.status === "rejected" ? String(result.reason) : "ok"))).toEqual(["ok", "ok", "ok", "ok"]);
    }
    expect((await t.owner.query("select count(*)::int as n from checklist_responses where inspection_id = $1 and version = 3", [inspectionId])).rows[0].n).toBe(2);
  });
});

describe("R04: a report shows maintenance as it was on the report date", () => {
  const W1 = "2026-09-11";
  const W2 = "2026-09-18";
  const W3 = "2026-09-25";
  let lab: string;

  beforeAll(async () => {
    lab = (await addLab(t, "History Lab")).lab.id;
    const pump = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Vacuum pump", tracking: "group", quantity: 3 })).item.id;
    // An issue on 3 units: 1 resolved on 10 Sep, the other 2 on 15 Sep, then the fault came back on 22 Sep.
    const issue = (await t.owner.query("insert into issues (item_id, summary, affected_quantity, first_identified, created_by) values ($1, 'Oil leak', 3, '2026-09-08', $2) returning id", [pump, t.admin.id])).rows[0].id;
    for (const [kind, quantity, on] of [["raised", 3, "2026-09-08"], ["partly_resolved", 1, "2026-09-10"], ["resolved", 2, "2026-09-15"], ["reopened", 3, "2026-09-22"]] as const) {
      await t.owner.query("insert into issue_events (issue_id, kind, quantity, note, actor_id, at) values ($1, $2, $3, 'test', $4, $5::date + time '10:00')", [issue, kind, quantity, t.admin.id, on]);
    }
    // One job created 9 Sep and completed 16 Sep; another created 20 Sep.
    const [pending, progress, completed, medium] = [await option("work_status.pending"), await option("work_status.in_progress"), await option("work_status.completed"), await option("priority.medium")];
    const job = async (title: string, created: string, status: string) =>
      (await t.owner.query("insert into work_orders (item_id, title, priority_id, status_id, created_by, created_at) values ($1, $2, $3, $4, $5, $6::date + time '09:00') returning id", [pump, title, medium, status, t.admin.id, created])).rows[0].id;
    const step = (order: string, from: string | null, to: string, on: string) =>
      t.owner.query("insert into work_order_events (work_order_id, from_status_id, to_status_id, note, actor_id, at) values ($1, $2, $3, 'test', $4, $5::date + time '11:00')", [order, from, to, t.admin.id, on]);
    const seal = await job("Replace seal", "2026-09-09", completed);
    await step(seal, null, pending, "2026-09-09");
    await step(seal, pending, progress, "2026-09-10");
    await step(seal, progress, completed, "2026-09-16");
    const later = await job("Order spare seals", "2026-09-20", pending);
    await step(later, null, pending, "2026-09-20");
  });

  test("the earlier Friday shows what was open then, with the quantities it had then", async () => {
    const report = await buildWeekReport(t.db, t.admin, lab, W1);
    expect(report.issues).toEqual([expect.objectContaining({ summary: "Oil leak", affected: 3, outstanding: 2, ageDays: 3 })]);
    expect(report.workOrders.map((order) => [order.title, order.status])).toEqual([["Replace seal", "In Progress"]]);
    expect((report.activity ?? []).map((line) => line.kind)).toEqual(["issue_raised", "work_created", "issue_partly_resolved", "work_progress"]);
  });

  test("work completed and an issue resolved during a week are reported for that week, and stop 'nothing to report'", async () => {
    const report = await buildWeekReport(t.db, t.admin, lab, W2);
    expect(report.issues).toEqual([]); // resolved on 15 Sep, although today's row is open again
    expect(report.workOrders).toEqual([]); // completed on 16 Sep; the job created on 20 Sep did not exist yet
    expect((report.activity ?? []).map((line) => [line.kind, line.on])).toEqual([["issue_resolved", "2026-09-15"], ["work_completed", "2026-09-16"]]);
    expect(report.blockers.some((gap) => gap.step === 2)).toBe(false);
    const inspectionId = (await mutate<Opened>(t.db, t.admin, "inspection.open", { labId: lab, weekEnding: W2 })).inspection.id;
    expect((await failure(mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: true }))).code).toBe("SOMETHING_TO_REPORT");
  });

  test("the later Friday shows the reopened issue in full and the job created by then", async () => {
    const report = await buildWeekReport(t.db, t.admin, lab, W3);
    expect(report.issues).toEqual([expect.objectContaining({ outstanding: 3, ageDays: 17 })]);
    expect(report.workOrders.map((order) => order.title)).toEqual(["Order spare seals"]);
  });
});

describe("R05: a week cannot be submitted with more units recorded than the record holds", () => {
  test("a record that shrank after it was checked blocks submission; an item that left stays visible but is not counted", async () => {
    const lab = (await addLab(t, "Roster Lab")).lab.id;
    const group = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Multimeter", tracking: "group", quantity: 10 })).item.id;
    const single = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Signal generator", tracking: "individual" })).item.id;
    const inspectionId = (await mutate<Opened>(t.db, t.admin, "inspection.open", { labId: lab, weekEnding: W })).inspection.id;
    await mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId: group, groups: [{ quantity: 10, presence: "present", condition: "working" }] });
    await mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId: single, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
    await mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: true });
    for (const itemKey of ["c1", "c2"]) await mutate(t.db, t.admin, "inspection.answer", { inspectionId, itemKey, result: "pass" });
    expect((await buildWeekReport(t.db, t.admin, lab, W)).blockers).toEqual([]);

    // Four of the ten are split away after the check, and the single asset is archived.
    await t.owner.query("update items set quantity = 6 where id = $1", [group]);
    await t.owner.query("update items set archived_at = now() where id = $1", [single]);
    const report = await buildWeekReport(t.db, t.admin, lab, W);
    expect(report.blockers).toHaveLength(1);
    expect(report.blockers[0]!.message).toContain("10 units were recorded, but the record now holds 6");
    expect(report.rows.find((row) => row.item.id === group)).toMatchObject({ overQuantity: 4, uncheckedQuantity: 0 });
    expect(report.rows.find((row) => row.item.id === single)).toMatchObject({ departed: "has been archived" });
    expect(report.warnings.some((gap) => gap.message.includes("has been archived"))).toBe(true);
    expect(report.availability.eligibleUnits).toBe(6);
    const refused = await failure(mutate(t.db, t.admin, "inspection.submit", { inspectionId, expectedVersion: report.inspection!.version }));
    expect(refused.code).toBe("NOT_READY");

    // Recording what is there now clears it, and availability is back within 100%.
    await mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId: group, groups: [{ quantity: 6, presence: "present", condition: "working" }] });
    const fixed = await buildWeekReport(t.db, t.admin, lab, W);
    expect(fixed.blockers).toEqual([]);
    expect(fixed.availability).toMatchObject({ workingUnits: 6, eligibleUnits: 6, percent: 100 });
  });
});

describe("R08: checklist administration is for administrators", () => {
  test("a technician cannot list every lab's checklists", async () => {
    await saveChecklist(["Mechanics only: guards fitted"], labB);
    expect((await failure(listChecklistTemplates(t.db, tech))).status).toBe(403);
    expect((await listChecklistTemplates(t.db, t.admin)).length).toBe(2);
    // the technician still gets their own lab's checklist, and only that, through the weekly report
    expect((await failure(buildWeekReport(t.db, tech, labB, W))).status).toBe(403);
  });
});

describe("R09: rights are checked against the item as it is when the write happens", () => {
  test("an issue raised while the item is being moved to another lab is refused", async () => {
    const meter = (await mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name: "Clamp meter", tracking: "individual" })).item.id;
    const types = [await option("issue_types.power_issue")];
    const outcome = await whileLocked(
      "select id from items where id = $1 for update",
      meter,
      () => mutate(t.db, tech, "issue.create", { itemId: meter, summary: "Raised during a move", issueTypeIds: types, affectedQuantity: 1, firstIdentified: null }),
      "update items set lab_id = $1 where id = $2",
      [labB, meter],
      1500,
    );
    expect(outcome).toBeInstanceOf(AppError);
    expect((outcome as AppError).status).toBe(403);
    expect((await t.owner.query("select count(*)::int as n from issues where item_id = $1", [meter])).rows[0].n).toBe(0);
  });
});

describe("R10: reopened work needs its own evidence", () => {
  test("the earlier test result and outcome are kept in the history, not reused", async () => {
    type Order = { workOrder: { id: string; version: number; testResult: string | null; outcome: string | null; completionNote: string | null; events: { note: string | null }[] } };
    const created = await mutate<Order>(t.db, tech, "workorder.create", { itemId: bench, title: "Recalibrate", actionIds: [await option("required_actions.needs_repair")], priorityId: await option("priority.medium"), requiresTest: true });
    const move = (order: Order, to: string, extra: Record<string, unknown> = {}) => mutate<Order>(t.db, tech, "workorder.transition", { id: order.workOrder.id, expectedVersion: order.workOrder.version, to: `work_status.${to}`, ...extra });
    let order = await move(created, "in_progress");
    order = await move(order, "under_testing", { testResult: "Output 12.01 V" });
    order = await move(order, "completed", { note: "Adjusted trimmer", outcome: "Repaired" });
    expect(order.workOrder).toMatchObject({ testResult: "Output 12.01 V", outcome: "Repaired" });

    order = await mutate<Order>(t.db, tech, "workorder.reopen", { id: order.workOrder.id, expectedVersion: order.workOrder.version, note: "Drifted again" });
    expect(order.workOrder).toMatchObject({ testResult: null, outcome: null, completionNote: null });
    expect(order.workOrder.events.at(-1)!.note).toContain("earlier outcome: Repaired; test result: Output 12.01 V");
    const audit = (await t.owner.query("select detail from audit_events where action = 'workorder.reopen' and entity_id = $1", [order.workOrder.id])).rows[0].detail;
    expect(audit.previous).toMatchObject({ outcome: "Repaired", testResult: "Output 12.01 V", completionNote: "Adjusted trimmer" });

    const untested = await failure(move(order, "completed", { note: "Adjusted again", outcome: "Repaired" }));
    expect(untested.issues.map((issue) => issue.path)).toEqual(["testResult"]);
    order = await move(order, "completed", { note: "Adjusted again", outcome: "Repaired", testResult: "Output 12.00 V" });
    expect(order.workOrder.testResult).toBe("Output 12.00 V");
  });
});

describe("R11: an administrator's password reset is not overtaken", () => {
  test("a sign-in that was checking the old password when the reset happened gets no session", async () => {
    const user = await addUser(t, "technician", "Race Signin", [labA]);
    const replaced = await hashPassword("a completely different pass 77");
    const outcome = await whileLocked(
      "select id from users where id = $1 for update",
      user.id,
      () => signIn(t.db, { login: user.login, password: TEST_PASSWORD, ip: "10.0.9.1" }),
      "update users set password_hash = $1, must_change_password = true where id = $2",
      [replaced, user.id],
    );
    expect(outcome).toBeInstanceOf(AppError);
    expect((await t.owner.query("select count(*)::int as n from sessions where user_id = $1 and revoked_at is null", [user.id])).rows[0].n).toBe(0);
  });

  test("a password change that started before the reset does not replace the reset password", async () => {
    const user = await addUser(t, "technician", "Race Change", [labA]);
    const replaced = await hashPassword("a completely different pass 78");
    const outcome = await whileLocked(
      "select id from users where id = $1 for update",
      user.id,
      () => changePassword(t.db, user, { current: TEST_PASSWORD, next: "my own new password 2026" }),
      "update users set password_hash = $1, must_change_password = true where id = $2",
      [replaced, user.id],
      4000,
    );
    expect(outcome).toBeInstanceOf(AppError);
    expect((outcome as AppError).issues[0]?.path).toBe("current");
    expect((await t.owner.query("select password_hash, must_change_password from users where id = $1", [user.id])).rows[0]).toEqual({ password_hash: replaced, must_change_password: true });
  });
});

describe("R12: lists come in pages and counts are counted", () => {
  test("issues page in a fixed order with a cursor; the summary counts everything", async () => {
    const lab = (await addLab(t, "Paging Lab")).lab.id;
    const item = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Soldering station", tracking: "group", quantity: 5 })).item.id;
    const types = [await option("issue_types.power_issue")];
    for (const summary of ["One", "Two", "Three", "Four", "Five"]) await mutate(t.db, t.admin, "issue.create", { itemId: item, summary, issueTypeIds: types, affectedQuantity: 1, firstIdentified: null });
    const first = page(await listIssues(t.db, t.admin, { labId: lab, limit: 3 }), 2);
    expect(first.rows.map((issue) => issue.summary)).toEqual(["One", "Two"]);
    expect(first.nextCursor).not.toBeNull();
    const second = page(await listIssues(t.db, t.admin, { labId: lab, after: first.nextCursor!, limit: 3 }), 2);
    const third = page(await listIssues(t.db, t.admin, { labId: lab, after: second.nextCursor!, limit: 3 }), 2);
    expect([...second.rows, ...third.rows].map((issue) => issue.summary)).toEqual(["Three", "Four", "Five"]);
    expect(third.nextCursor).toBeNull();
    expect(await issueSummary(t.db, t.admin, { labId: lab })).toMatchObject({ openIssues: 5, distinctItems: 1, openWorkOrders: 0, overdueWorkOrders: 0, highestOpenPriority: null });
    // a report takes every open issue, whatever the page size of the screen
    expect((await buildWeekReport(t.db, t.admin, lab, W)).issues).toHaveLength(5);
  });
});