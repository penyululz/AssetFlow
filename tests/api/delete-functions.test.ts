import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildWeekReport } from "@/lib/server/reports";
import { addLab, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

// The database functions that delete an archived thing for good. Only they may remove history rows:
// the history guards stand aside while one of them runs, and the application's own account still has
// no permission to delete history by any other route.

type One = { item: { id: string; version: number; tag: string } };
let t: TestDb;
let labA: string;
let labB: string;
const opt: Record<string, string> = {};
const WEEK = "2026-12-11";

const make = (name: string, extra: Record<string, unknown> = {}) =>
  mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name, tracking: "individual", ...extra });
const archive = async (id: string) => mutate(t.db, t.admin, "item.archive", { id });
const purge = (fn: string, id: string) => t.db.execute(sql`select ${sql.raw(fn)}(${id}::uuid)`);
const count = async (table: string, column: string, id: string) =>
  Number((await t.owner.query(`select count(*)::int as n from ${table} where ${column} = $1`, [id])).rows[0].n);

beforeAll(async () => {
  t = await openTestDb("lr3_delete_fn");
  await itemsExistSince(t, "2026-01-01");
  labA = (await addLab(t, "Delete Lab A")).lab.id;
  labB = (await addLab(t, "Delete Lab B")).lab.id;
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

describe("the history guards", () => {
  test("still refuse a delete outside the delete functions", async () => {
    // Rows to refuse: a guard on an empty table has nothing to stop.
    const kept = await make("Guarded scope");
    await mutate(t.db, t.admin, "issue.create", { itemId: kept.item.id, summary: "Loose knob", issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1 });
    await mutate(t.db, t.admin, "assessment.create", {
      itemId: kept.item.id,
      groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"], physicalConditionId: opt["physical_condition.good"] }],
    });
    // The application's account has no permission to delete history at all, flag or no flag.
    await expect(t.db.execute(sql`select set_config('lr.purging', 'on', true)`).then(() => t.db.execute(sql`delete from issue_events`))).rejects.toThrow();
    // The schema owner can, but the guard still refuses without the flag a delete function sets.
    await expect(t.owner.query("delete from item_tags")).rejects.toThrow(/append-only/);
    await expect(t.owner.query("delete from assessments")).rejects.toThrow(/never deleted/);
  });
});

describe("lr_delete_item", () => {
  test("refuses an item that is not archived", async () => {
    const live = await make("Live scope");
    await expect(purge("lr_delete_item", live.item.id)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/not archived/) } });
    expect(await count("items", "id", live.item.id)).toBe(1);
  });

  test("removes the item and its history, keeps the audit trail and the submitted report as filed", async () => {
    const scope = await make("Scope to delete");
    const id = scope.item.id;
    const inspectionId = (await mutate<{ inspection: { id: string } }>(t.db, t.admin, "inspection.open", { labId: labA, weekEnding: WEEK })).inspection.id;
    await mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId: id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
    const report = await buildWeekReport(t.db, t.admin, labA, WEEK);
    for (const item of report.checklist?.items ?? []) await mutate(t.db, t.admin, "inspection.answer", { inspectionId, itemKey: item.key, result: "pass", note: null });
    if (report.blockers.some((gap) => gap.step === 2)) await mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: true });
    for (const other of (await t.owner.query("select id from items where lab_id = $1 and archived_at is null and id <> $2", [labA, id])).rows) {
      await mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId: other.id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
    }
    const version = Number((await t.owner.query("select version from inspections where id = $1", [inspectionId])).rows[0].version);
    await mutate(t.db, t.admin, "inspection.submit", { inspectionId, expectedVersion: version });
    const filed = (await t.owner.query("select snapshot from report_revisions where inspection_id = $1", [inspectionId])).rows[0].snapshot;

    await mutate(t.db, t.admin, "issue.create", { itemId: id, summary: "No trace", issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1 });
    await mutate(t.db, t.admin, "workorder.create", { itemId: id, title: "Check probe", actionIds: [opt["required_actions.needs_repair"]], priorityId: opt["priority.medium"] });
    await mutate(t.db, t.admin, "assessment.create", {
      itemId: id,
      groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"], physicalConditionId: opt["physical_condition.good"] }],
    });
    await archive(id);
    await purge("lr_delete_item", id);

    for (const [table, column] of [
      ["items", "id"], ["issues", "item_id"], ["work_orders", "item_id"], ["assessments", "item_id"],
      ["observations", "item_id"], ["item_tags", "item_id"], ["item_state_history", "item_id"],
    ] as const) {
      expect(await count(table, column, id), table).toBe(0);
    }
    expect(await count("audit_events", "entity_id", id)).toBeGreaterThan(0);
    const after = (await t.owner.query("select snapshot from report_revisions where inspection_id = $1", [inspectionId])).rows[0].snapshot;
    expect(after).toEqual(filed);
    expect((await t.owner.query("select count(*)::int as n from changes where entity = 'item' and entity_id = $1", [id])).rows[0].n).toBeGreaterThan(0);
  });

  test("keeps the other items of a transfer order", async () => {
    const a = await make("Sent kit A");
    const b = await make("Sent kit B");
    type Order = { transfer: { id: string; version: number; lines: { id: string; itemId: string }[] } };
    const sent = await mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: a.item.id }, { itemId: b.item.id }] });
    await mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: sent.transfer.lines.map((line) => ({ lineId: line.id, quantity: 1 })) });
    await archive(a.item.id);
    await purge("lr_delete_item", a.item.id);
    expect(await count("transfer_lines", "item_id", a.item.id)).toBe(0);
    expect(await count("transfer_lines", "item_id", b.item.id)).toBe(1);
    expect(await count("transfer_orders", "id", sent.transfer.id)).toBe(1);
    expect(await count("items", "id", b.item.id)).toBe(1);
  });
});

describe("lr_delete_custom_field", () => {
  test("takes the field's answers off items and keeps their other answers", async () => {
    const option = async (field: string, label: string, parentId?: string) => (await mutate<{ option: { id: string } }>(t.db, t.admin, "ref.create", { field, label, parentId })).option.id;
    const scopeId = await option("product_type", "Delete type", await option("product_category", "Delete category", await option("product_group", "Delete group")));
    type Field = { field: { id: string; version: number } };
    const gone = await mutate<Field>(t.db, t.admin, "customField.create", { scopeId, label: "Asset sticker", kind: "text", required: false });
    const kept = await mutate<Field>(t.db, t.admin, "customField.create", { scopeId, label: "Room phone", kind: "text", required: false });
    const pc = await make("Field PC", { productTypeId: scopeId, custom: { [gone.field.id]: "AS-1", [kept.field.id]: "555" } });
    await mutate(t.db, t.admin, "customField.archive", { id: gone.field.id, expectedVersion: gone.field.version });
    await purge("lr_delete_custom_field", gone.field.id);
    const custom = (await t.owner.query("select custom from items where id = $1", [pc.item.id])).rows[0].custom;
    expect(custom).toEqual({ [kept.field.id]: "555" });
    expect(await count("custom_fields", "id", gone.field.id)).toBe(0);
  });
});
