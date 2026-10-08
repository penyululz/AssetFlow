import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import ExcelJS from "exceljs";
import { periodFacts, periodToExcel, periodToPdf } from "@/lib/server/export-period";
import { buildPeriodReport } from "@/lib/server/period";
import { buildWeekReport } from "@/lib/server/reports";
import type { Actor } from "@/lib/server/auth";
import { addLab, addUser, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string } };
let t: TestDb;
let lab: string;
let tech: Actor;
let approver: Actor;
let bench: string;
let scope: string;

/** History is written straight into the disposable test database so events can carry past dates. */
async function pastIssue(itemId: string, summary: string, first: string, events: [kind: string, on: string][]) {
  const id = (await t.owner.query("insert into issues (item_id, summary, affected_quantity, first_identified, created_by, created_at) values ($1, $2, 1, $3, $4, $3::date + time '09:00') returning id", [itemId, summary, first, tech.id])).rows[0].id as string;
  await t.owner.query("insert into issue_events (issue_id, kind, quantity, note, actor_id, at) values ($1, 'raised', 1, $2, $3, $4::date + time '09:00')", [id, summary, tech.id, first]);
  for (const [kind, on] of events) await t.owner.query("insert into issue_events (issue_id, kind, quantity, note, actor_id, at) values ($1, $2, 1, 'test', $3, $4::date + time '10:00')", [id, kind, tech.id, on]);
  const lastKind = events.at(-1)?.[0];
  if (lastKind === "resolved") await t.owner.query("update issues set status = 'resolved', resolved_quantity = 1, resolved_at = $2::date + time '10:00' where id = $1", [id, events.at(-1)![1]]);
  return id;
}
async function pastOrder(itemId: string, title: string, created: string, due: string | null, events: [toKey: string, on: string][]) {
  const option = async (key: string) => (await t.owner.query("select id from ref_options where seed_key = $1", [key])).rows[0].id as string;
  const pending = await option("work_status.pending");
  const id = (await t.owner.query("insert into work_orders (item_id, title, priority_id, status_id, due_date, created_by, created_at) values ($1, $2, $3, $4, $5, $6, $7::date + time '09:00') returning id", [itemId, title, await option("priority.medium"), pending, due, tech.id, created])).rows[0].id as string;
  await t.owner.query("insert into work_order_events (work_order_id, to_status_id, note, actor_id, at) values ($1, $2, $3, $4, $5::date + time '09:00')", [id, pending, title, tech.id, created]);
  let current = pending;
  for (const [key, on] of events) {
    const next = await option(`work_status.${key}`);
    await t.owner.query("insert into work_order_events (work_order_id, from_status_id, to_status_id, note, actor_id, at) values ($1, $2, $3, 'test', $4, $5::date + time '10:00')", [id, current, next, tech.id, on]);
    current = next;
  }
  await t.owner.query("update work_orders set status_id = $2 where id = $1", [id, current]);
  return id;
}
async function submitWeek(week: string, working: number, approve: boolean) {
  const opened = await mutate<{ inspection: { id: string } }>(t.db, tech, "inspection.open", { labId: lab, weekEnding: week });
  const id = opened.inspection.id;
  const groups = working === 10 ? [{ quantity: 10, presence: "present", condition: "working" }] : [{ quantity: working, presence: "present", condition: "working" }, { quantity: 10 - working, presence: "present", condition: "not_working", note: "No output" }];
  await mutate(t.db, tech, "inspection.observe", { inspectionId: id, itemId: bench, groups });
  await mutate(t.db, tech, "inspection.observe", { inspectionId: id, itemId: scope, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
  // These weeks have issues and work recorded in them, so there is nothing to declare (and the host would refuse it).
  const before = await buildWeekReport(t.db, tech, lab, week);
  if (before.issues.length + before.workOrders.length + (before.activity ?? []).length === 0) await mutate(t.db, tech, "inspection.declare", { inspectionId: id, noIncidents: true });
  const version = async () => (await buildWeekReport(t.db, tech, lab, week)).inspection!.version;
  await mutate(t.db, tech, "inspection.submit", { inspectionId: id, expectedVersion: await version() });
  if (approve) await mutate(t.db, approver, "inspection.review", { inspectionId: id, expectedVersion: await version(), decision: "approved" });
}

beforeAll(async () => {
  t = await openTestDb("lr3_period");
  await itemsExistSince(t, "2026-01-01");
  lab = (await addLab(t, "Electronics")).lab.id;
  tech = await addUser(t, "technician", "Period Tech", [lab]);
  approver = await addUser(t, "approver", "Period Approver");
  bench = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Bench supply", tracking: "group", quantity: 10 })).item.id;
  scope = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Oscilloscope", tracking: "individual" })).item.id;

  // Issues, seen from September 2026:
  await pastIssue(bench, "A: open before, still open", "2026-08-10", []);
  await pastIssue(bench, "B: open before, resolved in September", "2026-08-20", [["resolved", "2026-09-08"]]);
  await pastIssue(bench, "C: resolved in August, stays resolved", "2026-08-01", [["resolved", "2026-08-15"]]);
  await pastIssue(scope, "D: resolved in August, came back in September", "2026-08-02", [["resolved", "2026-08-12"], ["reopened", "2026-09-10"]]);
  await pastIssue(scope, "E: raised and resolved in September", "2026-09-03", [["resolved", "2026-09-20"]]);
  await pastIssue(scope, "F: raised in September, resolved, reopened, resolved again", "2026-09-05", [["resolved", "2026-09-09"], ["reopened", "2026-09-15"], ["resolved", "2026-09-25"]]);
  await pastIssue(scope, "G: raised in September, open", "2026-09-28", []);
  await pastIssue(scope, "H: raised in October", "2026-10-02", []);

  // Work orders:
  await pastOrder(bench, "W1 open before, overdue at end", "2026-08-05", "2026-09-15", [["in_progress", "2026-08-06"]]);
  await pastOrder(bench, "W2 open before, completed in September", "2026-08-07", null, [["in_progress", "2026-08-08"], ["completed", "2026-09-11"]]);
  await pastOrder(bench, "W3 created and cancelled in September", "2026-09-02", null, [["cancelled", "2026-09-04"]]);
  await pastOrder(scope, "W4 completed in August, reopened in September", "2026-08-03", "2026-10-30", [["in_progress", "2026-08-04"], ["completed", "2026-08-20"], ["in_progress", "2026-09-17"]]);
  await pastOrder(scope, "W5 created in October", "2026-10-01", null, []);

  // Weekly reports for September 2026 (Fridays 4, 11, 18, 25): two approved, one waiting, one never submitted.
  await submitWeek("2026-09-04", 10, true);
  await submitWeek("2026-09-11", 8, true);
  await submitWeek("2026-09-18", 6, false);
  await mutate(t.db, tech, "inspection.open", { labId: lab, weekEnding: "2026-09-25" });
});
afterAll(async () => t.close());

const september = () => buildPeriodReport(t.db, approver, lab, "2026-09-01", "2026-09-30");

describe("scenario T: the monthly backlog reconciles", () => {
  test("opening + raised + reopened - resolved = closing, and an old resolution is not counted again", async () => {
    const { issues } = await september();
    // opening: A, B (C and D were resolved before September)
    // raised: E, F, G; reopened: D, F; resolved: B, E, F twice; closing: A, D, G
    expect(issues).toMatchObject({ opening: 2, raised: 3, reopened: 2, resolved: 4, closing: 3, balanced: true });
    expect(issues.rows.map((row) => row.summary[0]).sort()).toEqual(["A", "B", "D", "E", "F", "G"]); // C had no activity; H is after the period
    expect(issues.rows.find((row) => row.summary.startsWith("A"))).toMatchObject({ openAtEnd: true, ageDays: 51 }); // age on 30 September, not today
    expect(issues.rows.find((row) => row.summary.startsWith("E"))).toMatchObject({ openAtEnd: false, ageDays: null });
  });

  test("October starts where September ended", async () => {
    const october = await buildPeriodReport(t.db, approver, lab, "2026-10-01", "2026-10-31");
    expect(october.issues.opening).toBe(3);
    expect(october.issues).toMatchObject({ raised: 1, reopened: 0, resolved: 0, closing: 4, balanced: true });
    expect(october.workOrders).toMatchObject({ opening: 2, created: 1, closing: 3, balanced: true });
  });

  test("work orders reconcile; completed and cancelled are kept apart; overdue is judged on the last day", async () => {
    const { workOrders } = await september();
    expect(workOrders).toMatchObject({ opening: 2, created: 1, reopened: 1, completed: 1, cancelled: 1, closing: 2, overdueAtEnd: 1, balanced: true });
    expect(workOrders.rows.find((row) => row.title.startsWith("W1"))).toMatchObject({ openAtEnd: true, overdueAtEnd: true, statusAtEnd: "In Progress" });
    expect(workOrders.rows.find((row) => row.title.startsWith("W2"))).toMatchObject({ openAtEnd: false, finishedOn: "2026-09-11", statusAtEnd: "Completed" });
    expect(workOrders.rows.find((row) => row.title.startsWith("W4"))).toMatchObject({ openAtEnd: true, overdueAtEnd: false });
    expect(workOrders.rows.some((row) => row.title.startsWith("W5"))).toBe(false);
  });
});

describe("weeks and equipment in a period", () => {
  test("every Friday is listed; a week that was not submitted is a gap with no figures", async () => {
    const report = await september();
    expect(report.weeks.map((week) => [week.weekEnding, week.status, week.percent])).toEqual([
      ["2026-09-04", "approved", 100],
      ["2026-09-11", "approved", 81.8],
      ["2026-09-18", "submitted", 63.6],
      ["2026-09-25", "draft", null],
    ]);
    expect(report.coverage).toEqual({ expectedWeeks: 4, storedWeeks: 3, approvedWeeks: 2, waitingWeeks: 1, returnedWeeks: 0, missingWeeks: ["2026-09-25"] });
    expect(report.availability).toEqual({ meanPercent: 81.8, weeksCounted: 3, lowest: { weekEnding: "2026-09-18", percent: 63.6 } });
  });

  test("distinct equipment is not multiplied by the number of weeks", async () => {
    const { equipment } = await september();
    expect(equipment).toMatchObject({ distinctRecords: 2, inspectedRecords: 2, unitInspections: 33, registeredUnits: 11, registeredAsOf: "2026-09-18" });
    expect(equipment.rows.find((row) => row.name === "Bench supply")).toMatchObject({ units: 10, weeksChecked: 3, latestWeek: "2026-09-18", working: 6, notWorking: 4, note: "No output" });
  });

  test("the Excel and PDF versions carry the same figures as the screen", async () => {
    const report = await september();
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await periodToExcel(report)) as unknown as ArrayBuffer);
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(["Summary", "Weeks", "Equipment", "Issues", "Work orders"]);
    const summary = Object.fromEntries(book.getWorksheet("Summary")!.getSheetValues().slice(1).map((row) => [(row as unknown[])[1], (row as unknown[])[2]]));
    expect(summary["Issues: open at the end"]).toBe(report.issues.closing);
    expect(summary["Work orders: overdue at the end"]).toBe(1);
    expect(summary["Unit checks added up over all weeks"]).toBe(33);
    expect(book.getWorksheet("Weeks")!.rowCount).toBe(1 + 4);
    expect(book.getWorksheet("Issues")!.rowCount).toBe(1 + report.issues.rows.length);
    expect(Object.fromEntries(periodFacts(report))["Weeks with no submitted report"]).toBe("25-Sep-2026");
    const pdf = await periodToPdf(report);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(3_000);
  });

  test("a period with no weekly reports says so instead of inventing figures", async () => {
    const empty = await buildPeriodReport(t.db, approver, lab, "2026-07-01", "2026-07-31");
    expect(empty.weeks.every((week) => week.status === "not_started")).toBe(true);
    expect(empty.availability.meanPercent).toBeNull();
    expect(empty.equipment).toMatchObject({ distinctRecords: 0, registeredUnits: null });
    expect(empty.issues).toMatchObject({ opening: 0, closing: 0, balanced: true });
  });

  test("the period is validated and a technician outside the lab is refused", async () => {
    const outsider = await addUser(t, "technician", "Period Outsider", [(await addLab(t, "Elsewhere")).lab.id]);
    await expect(buildPeriodReport(t.db, outsider, lab, "2026-09-01", "2026-09-30")).rejects.toMatchObject({ status: 403 });
    const bad = await buildPeriodReport(t.db, approver, lab, "2026-09-30", "2026-09-01").catch((error: AppError) => error);
    expect((bad as AppError).issues[0]?.path).toBe("to");
    await expect(buildPeriodReport(t.db, approver, lab, "2025-01-01", "2026-09-01")).rejects.toMatchObject({ status: 400 });
    await expect(buildPeriodReport(t.db, approver, lab, "2026-02-30", "2026-03-01")).rejects.toMatchObject({ status: 400 });
  });
});