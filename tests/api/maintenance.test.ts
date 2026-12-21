import { afterAll, beforeAll, expect, test } from "vitest";
import { listInventory } from "@/lib/server/assets/inventory";
import type { WorkOrder } from "@/lib/server/maintenance/issues";
import { listReference, type RefOption } from "@/lib/server/reference";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

// The Maintenance page lists the items that need maintenance: an open issue, a work order not finished
// or cancelled, or a unit not working in the latest assessment. Nothing else.

type One = { item: { id: string } };
let t: TestDb;
let lab: string;
let options: RefOption[];
const opt = (key: string) => options.find((option) => option.seedKey === key)!.id;
const asset = async (name: string) => (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name, tracking: "individual" })).item.id;
const needing = async () => (await listInventory(t.db, t.admin, { labId: lab, needsMaintenance: true })).items.map((item) => item.name).sort();

beforeAll(async () => {
  t = await openTestDb("lr3_maintenance");
  lab = (await addLab(t, "Electronics")).lab.id;
  options = await listReference(t.db, t.admin, {});
});
afterAll(async () => t.close());

test("only items with an open issue or unfinished work order are listed, and they leave the list when it is dealt with", async () => {
  await asset("Fine scope");
  const issued = await asset("Broken scope");
  const worked = await asset("Scope in repair");
  const issue = await mutate<{ issue: { id: string; version: number } }>(t.db, t.admin, "issue.create", {
    itemId: issued,
    summary: "Does not power on",
    issueTypeIds: [opt("issue_types.power_issue")],
    affectedQuantity: 1,
  });
  const order = await mutate<{ workOrder: WorkOrder }>(t.db, t.admin, "workorder.create", {
    itemId: worked,
    title: "Replace fuse",
    actionIds: [opt("required_actions.needs_repair")],
    priorityId: opt("priority.medium"),
  });
  expect(await needing()).toEqual(["Broken scope", "Scope in repair"]);

  // A cancelled work order no longer counts.
  await mutate(t.db, t.admin, "workorder.transition", { id: order.workOrder.id, expectedVersion: order.workOrder.version, to: "work_status.cancelled", note: "Not needed" });
  expect(await needing()).toEqual(["Broken scope"]);
  // Nor does a resolved issue.
  await mutate(t.db, t.admin, "issue.resolve", { id: issue.issue.id, expectedVersion: issue.issue.version, quantity: 1, note: "Fuse replaced" });
  expect(await needing()).toEqual([]);
});
