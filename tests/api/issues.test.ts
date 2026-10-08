import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { getItemDetail } from "@/lib/server/inventory";
import { issueSummary, listIssues, listWorkOrders, type Issue, type WorkOrder } from "@/lib/server/issues";
import { listReference, type RefOption } from "@/lib/server/reference";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number } };
type I = { issue: Issue };
type W = { workOrder: WorkOrder };

let t: TestDb;
let lab: string;
let other: string;
let options: RefOption[];
const opt = (key: string) => options.find((option) => option.seedKey === key)!.id;

beforeAll(async () => {
  t = await openTestDb("lr3_issues");
  lab = (await addLab(t, "Electronics")).lab.id;
  other = (await addLab(t, "Networking")).lab.id;
  options = await listReference(t.db, t.admin, {});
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
const asset = (name: string, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name, tracking: "individual", ...extra });
const raise = (itemId: string, extra: Record<string, unknown> = {}) =>
  mutate<I>(t.db, t.admin, "issue.create", { itemId, summary: "Does not power on", issueTypeIds: [opt("issue_types.power_issue")], affectedQuantity: 1, ...extra });
const order = (itemId: string, extra: Record<string, unknown> = {}) =>
  mutate<W>(t.db, t.admin, "workorder.create", { itemId, title: "Repair", actionIds: [opt("required_actions.needs_repair")], priorityId: opt("priority.medium"), ...extra });
const move = (wo: WorkOrder, to: string, extra: Record<string, unknown> = {}, actor = t.admin) =>
  mutate<W>(t.db, actor, "workorder.transition", { id: wo.id, expectedVersion: wo.version, to, ...extra });

describe("issues persist with their own identity and age", () => {
  test("scenario L: an issue keeps one ID and its original date however many weeks pass", async () => {
    const pc = await asset("Aged PC");
    const made = await raise(pc.item.id, { firstIdentified: "2026-09-11" });
    expect(made.issue.ref).toMatch(/^ISS-\d{5}$/);
    expect(made.issue).toMatchObject({ status: "open", firstIdentified: "2026-09-11", affectedQuantity: 1, outstandingQuantity: 1 });
    // four later weekly reports each ask "what is open as of this Friday": the same issue, the same date, a growing age
    const weeks = ["2026-09-18", "2026-09-25", "2026-10-02", "2026-10-09"];
    const seen = [];
    for (const asOf of weeks) seen.push((await listIssues(t.db, t.admin, { itemId: pc.item.id, asOf }))[0]!);
    expect(new Set(seen.map((issue) => issue.id)).size).toBe(1);
    expect(seen.map((issue) => issue.ageDays)).toEqual([7, 14, 21, 28]);
    expect(seen.every((issue) => issue.firstIdentified === "2026-09-11")).toBe(true);
    // before it was identified it is not in the report at all
    expect(await listIssues(t.db, t.admin, { itemId: pc.item.id, asOf: "2026-09-04" })).toEqual([]);
  });

  test("scenario M: repairing two of five affected units leaves three; the original finding of five is kept", async () => {
    const group = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Workstation Row", tracking: "group", quantity: 25 });
    const made = await raise(group.item.id, { affectedQuantity: 5, summary: "No display" });
    const part = await mutate<I>(t.db, t.admin, "issue.resolve", { id: made.issue.id, expectedVersion: made.issue.version, quantity: 2, note: "Replaced two cables, retested" });
    expect(part.issue).toMatchObject({ status: "open", affectedQuantity: 5, resolvedQuantity: 2, outstandingQuantity: 3 });
    expect((await failure(mutate(t.db, t.admin, "issue.resolve", { id: made.issue.id, expectedVersion: part.issue.version, quantity: 4, note: "Too many" }))).code).toBe("OVER_RESOLUTION");
    const done = await mutate<I>(t.db, t.admin, "issue.resolve", { id: made.issue.id, expectedVersion: part.issue.version, quantity: 3, note: "Remaining three repaired" });
    expect(done.issue).toMatchObject({ status: "resolved", outstandingQuantity: 0, affectedQuantity: 5 });
    expect(done.issue.events.map((event) => event.kind)).toEqual(["raised", "partly_resolved", "resolved"]);
  });

  test("scenario N: two issues on one asset are two issues and one affected asset", async () => {
    const pc = await asset("Two Faults PC");
    await raise(pc.item.id, { summary: "Battery will not charge", issueTypeIds: [opt("issue_types.battery_issue")] });
    await raise(pc.item.id, { summary: "Cracked lid", issueTypeIds: [opt("issue_types.physical_damage")] });
    const summary = await issueSummary(t.db, t.admin, { labId: lab, itemId: pc.item.id });
    expect(summary).toMatchObject({ openIssues: 2, distinctItems: 1 });
  });

  test("a resolved issue can be reopened with a reason and keeps its history and original date", async () => {
    const pc = await asset("Reopened PC");
    const made = await raise(pc.item.id, { firstIdentified: "2026-09-04" });
    const done = await mutate<I>(t.db, t.admin, "issue.resolve", { id: made.issue.id, expectedVersion: made.issue.version, quantity: 1, note: "New PSU" });
    expect((await failure(mutate(t.db, t.admin, "issue.reopen", { id: made.issue.id, expectedVersion: done.issue.version, note: " " }))).issues[0]?.path).toBe("note");
    const again = await mutate<I>(t.db, t.admin, "issue.reopen", { id: made.issue.id, expectedVersion: done.issue.version, note: "Fault came back" });
    expect(again.issue).toMatchObject({ status: "open", firstIdentified: "2026-09-04", outstandingQuantity: 1 });
    expect(again.issue.events.map((event) => event.kind)).toEqual(["raised", "resolved", "reopened"]);
  });

  test("No Issue cannot be combined with another issue type, and an issue needs a real type", async () => {
    const pc = await asset("Rule PC");
    const both = await failure(raise(pc.item.id, { issueTypeIds: [opt("issue_types.no_issue"), opt("issue_types.hardware_issue")] }));
    expect(both.issues[0]).toMatchObject({ path: "issueTypeIds" });
    expect((await failure(raise(pc.item.id, { issueTypeIds: [opt("priority.high")] }))).issues[0]?.path).toBe("issueTypeIds");
    const two = await raise(pc.item.id, { issueTypeIds: [opt("issue_types.battery_issue"), opt("issue_types.power_issue")] });
    expect(two.issue.issueTypes.sort()).toEqual(["Battery Issue", "Power Issue"]);
    expect((await failure(raise(pc.item.id, { affectedQuantity: 2 }))).issues[0]?.path).toBe("affectedQuantity");
  });
});

describe("work orders (taxonomy checks 9, 10, 12)", () => {
  test("check 9: several work orders on one asset keep their own owner, priority and status; finishing one changes nothing else", async () => {
    const pc = await asset("Busy Laptop");
    const fault = await raise(pc.item.id, { summary: "Battery fault", issueTypeIds: [opt("issue_types.battery_issue")] });
    const tech = await addUser(t, "technician", "Owner One", [lab]);
    const clean = await order(pc.item.id, { title: "Clean the fans", actionIds: [opt("required_actions.needs_cleaning")], priorityId: opt("priority.low"), ownerId: tech.id });
    const repair = await order(pc.item.id, { title: "Replace the battery", issueId: fault.issue.id, actionIds: [opt("required_actions.needs_parts_replacement")], priorityId: opt("priority.high") });
    expect(clean.workOrder.ref).toMatch(/^WO-\d{5}$/);
    const started = await move(clean.workOrder, "work_status.in_progress");
    const done = await move(started.workOrder, "work_status.completed", { note: "Fans cleaned", outcome: "Cleaned as planned" });
    expect(done.workOrder).toMatchObject({ status: "Completed", owner: "Owner One", priority: "Low", outcome: "Cleaned as planned", completedBy: "Aisyah Admin" });
    const untouched = (await listWorkOrders(t.db, t.admin, { itemId: pc.item.id })).find((wo) => wo.id === repair.workOrder.id)!;
    expect(untouched).toMatchObject({ status: "Pending", priority: "High", owner: null });
    // completing the cleaning did not resolve the battery issue or change the item
    expect((await listIssues(t.db, t.admin, { itemId: pc.item.id }))[0]).toMatchObject({ status: "open" });
    expect(await getItemDetail(t.db, t.admin, pc.item.id)).toMatchObject({ lifecycle: "active", archived: false });
  });

  test("check 10: High/Pending and Low/Completed on one asset do not match a High + Completed filter", async () => {
    const pc = await asset("Filter Laptop");
    await order(pc.item.id, { title: "Urgent repair", priorityId: opt("priority.high") });
    const low = await order(pc.item.id, { title: "Tidy cables", priorityId: opt("priority.low"), actionIds: [opt("required_actions.needs_cleaning")] });
    const started = await move(low.workOrder, "work_status.in_progress");
    await move(started.workOrder, "work_status.completed", { note: "Done", outcome: "Tidied" });
    const match = (priority: string, status: string) =>
      listWorkOrders(t.db, t.admin, { itemId: pc.item.id, priorityIds: [opt(priority)], statusIds: [opt(status)] }).then((list) => list.map((wo) => wo.title));
    expect(await match("priority.high", "work_status.completed")).toEqual([]);
    expect(await match("priority.high", "work_status.pending")).toEqual(["Urgent repair"]);
    expect(await match("priority.low", "work_status.completed")).toEqual(["Tidy cables"]);
  });

  test("check 12: only mapped transitions are allowed; blocked states need a reason; testing can be required before completion", async () => {
    const pc = await asset("Transition PC");
    const made = await order(pc.item.id, { requiresTest: true });
    // not in the map: Pending cannot jump to Completed
    expect((await failure(move(made.workOrder, "work_status.completed", { note: "x", outcome: "x" }))).code).toBe("TRANSITION_NOT_ALLOWED");
    // waiting for parts needs to say which parts
    expect((await failure(move(made.workOrder, "work_status.waiting_for_parts"))).issues[0]?.path).toBe("note");
    const waiting = await move(made.workOrder, "work_status.waiting_for_parts", { note: "CMOS battery on order, PO 4471" });
    expect(waiting.workOrder).toMatchObject({ status: "Waiting for Parts", holdReason: "CMOS battery on order, PO 4471" });
    const working = await move(waiting.workOrder, "work_status.in_progress");
    expect(working.workOrder.holdReason).toBeNull();
    // completion needs a note, an outcome and, because this order requires it, a test result
    const noTest = await failure(move(working.workOrder, "work_status.completed", { note: "Fitted", outcome: "Repaired" }));
    expect(noTest.issues.map((issue) => issue.path)).toEqual(["testResult"]);
    const testing = await move(working.workOrder, "work_status.under_testing");
    const done = await move(testing.workOrder, "work_status.completed", { note: "Fitted", outcome: "Repaired", testResult: "Boots and keeps time after 24 h" });
    expect(done.workOrder).toMatchObject({ status: "Completed", testResult: "Boots and keeps time after 24 h" });
    expect(done.workOrder.events.map((event) => event.to)).toEqual(["Pending", "Waiting for Parts", "In Progress", "Under Testing", "Completed"]);
    // a finished order is not edited back with an ordinary transition
    expect((await failure(move(done.workOrder, "work_status.in_progress"))).code).toBe("TRANSITION_NOT_ALLOWED");
    expect((await failure(mutate(t.db, t.admin, "workorder.reopen", { id: done.workOrder.id, expectedVersion: done.workOrder.version, note: "" }))).issues[0]?.path).toBe("note");
    const reopened = await mutate<W>(t.db, t.admin, "workorder.reopen", { id: done.workOrder.id, expectedVersion: done.workOrder.version, note: "Clock drifting again" });
    expect(reopened.workOrder).toMatchObject({ status: "In Progress", completedBy: null });
    // a cancelled order reopens to Pending, and cancelling needs a reason
    const other = await order(pc.item.id, { title: "Second job" });
    expect((await failure(move(other.workOrder, "work_status.cancelled"))).issues[0]?.path).toBe("note");
    const cancelled = await move(other.workOrder, "work_status.cancelled", { note: "Duplicate of the first" });
    const back = await mutate<W>(t.db, t.admin, "workorder.reopen", { id: cancelled.workOrder.id, expectedVersion: cancelled.workOrder.version, note: "Not a duplicate after all" });
    expect(back.workOrder.status).toBe("Pending");
    // a stale change is refused
    expect((await failure(move(cancelled.workOrder, "work_status.pending"))).code).toMatch(/VERSION_CONFLICT|TRANSITION_NOT_ALLOWED/);
  });

  test("No Action Needed cannot be combined with other actions; open counts leave out finished orders", async () => {
    const pc = await asset("Count PC");
    const bad = await failure(order(pc.item.id, { actionIds: [opt("required_actions.no_action_needed"), opt("required_actions.needs_repair")] }));
    expect(bad.issues[0]?.path).toBe("actionIds");
    await order(pc.item.id, { priorityId: opt("priority.critical"), dueDate: "2026-10-01" });
    const done = await order(pc.item.id, { priorityId: opt("priority.low") });
    const cancelled = await move(done.workOrder, "work_status.cancelled", { note: "Not needed" });
    expect(cancelled.workOrder.status).toBe("Cancelled");
    const summary = await issueSummary(t.db, t.admin, { labId: lab, itemId: pc.item.id, asOf: "2026-10-09" });
    expect(summary).toMatchObject({ openWorkOrders: 1, highestOpenPriority: "Critical", overdueWorkOrders: 1 });
  });
});

describe("who can see and change issues and work orders", () => {
  test("technicians work only in their labs; approvers read; nobody outside the lab sees them", async () => {
    const pc = await asset("Scoped Issue PC");
    const made = await raise(pc.item.id);
    const wo = await order(pc.item.id, { issueId: made.issue.id });
    const mine = await addUser(t, "technician", "Issue Tech", [lab]);
    const theirs = await addUser(t, "technician", "Other Tech", [other]);
    const approver = await addUser(t, "approver", "Issue Approver");
    expect((await failure(mutate(t.db, theirs, "issue.create", { itemId: pc.item.id, summary: "x", issueTypeIds: [opt("issue_types.hardware_issue")], affectedQuantity: 1 }))).status).toBe(403);
    expect((await failure(move(wo.workOrder, "work_status.in_progress", {}, theirs))).status).toBe(403);
    expect((await failure(move(wo.workOrder, "work_status.in_progress", {}, approver))).status).toBe(403);
    expect((await listIssues(t.db, theirs, {})).some((issue) => issue.id === made.issue.id)).toBe(false);
    expect((await listWorkOrders(t.db, theirs, {})).some((entry) => entry.id === wo.workOrder.id)).toBe(false);
    expect((await listIssues(t.db, approver, {})).some((issue) => issue.id === made.issue.id)).toBe(true);
    const started = await move(wo.workOrder, "work_status.in_progress", {}, mine);
    expect(started.workOrder.status).toBe("In Progress");
  });
});
