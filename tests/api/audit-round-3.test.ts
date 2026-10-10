/**
 * The failure scenarios of the third audit round that live on the host (N05 to N08), against a real database.
 * N03 and N09 are in checkouts.test.ts; N01, N02 and N04 are in tests/unit/save-hook.test.ts.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { fridayOnOrAfter as weekOf_, nextFriday as weekAfter_, todayIn as today_ } from "@/lib/domain/weeks";
import type { Assessment } from "@/lib/server/assessments";
import type { Actor } from "@/lib/server/auth";
import { reconcile } from "@/lib/server/backlog";
import { AppError } from "@/lib/server/errors";
import { listInventory } from "@/lib/server/inventory";
import { buildWeekReport } from "@/lib/server/reports";
import { addLab, existedSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number; tag: string } };
type Saved = { assessment: Assessment };
let t: TestDb;
let admin: Actor;
const opt: Record<string, string> = {};
// The reporting week in progress today. (It was a fixed date once, and the tests stopped passing the day that week ended.)
const NOW = weekOf_(today_());

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const lab = async (name: string) => (await addLab(t, name)).lab.id;
const make = (labId: string, name: string, quantity?: number) =>
  mutate<One>(t.db, admin, "item.create", quantity ? { labId, kind: "equipment", name, tracking: "group", quantity } : { labId, kind: "equipment", name, tracking: "individual" });
const version = async (id: string) => (await t.owner.query("select version from items where id = $1", [id])).rows[0].version as number;
const dbNow = async () => (await t.owner.query("select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as at")).rows[0].at as string;
const pause = () => new Promise((resolve) => setTimeout(resolve, 60));

beforeAll(async () => {
  t = await openTestDb("lr3_round3");
  admin = t.admin;
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

test("N05: correcting an old assessment does not turn it into an assessment of today's units", async () => {
  const a = await lab("Stamp Lab");
  const pcs = await make(a, "Lab PC", 25);
  const row = async () => (await listInventory(t.db, admin, { labId: a })).items.find((entry) => entry.id === pcs.item.id)!;
  const groups = [
    { quantity: 20, functionalConditionId: opt["functional_condition.working"]! },
    { quantity: 5, functionalConditionId: opt["functional_condition.not_working"]!, note: "No power" },
  ];
  const first = (await mutate<Saved>(t.db, admin, "assessment.create", { itemId: pcs.item.id, groups })).assessment;
  expect((await row()).assessment).toMatchObject({ assessedQuantity: 25, matchesPool: true });
  await pause();
  const whileTwentyFive = await dbNow();
  await pause();

  // Five units leave the record. Which five is not known, so the assessment no longer describes the pool.
  await mutate(t.db, admin, "item.update", { id: pcs.item.id, expectedVersion: await version(pcs.item.id), name: "Lab PC", quantity: 20 });
  expect((await row()).assessment).toMatchObject({ assessedQuantity: 25, matchesPool: false });

  // Only the note is corrected. It is still evidence about the 25 units there were, and still does not match.
  const amended = (await mutate<Saved>(t.db, admin, "assessment.amend", { id: first.id, reason: "Typo in the note", notes: "Corrected wording", groups })).assessment;
  expect(amended).toMatchObject({ revision: 2, assessedQuantity: 25 });
  expect((await row()).assessment).toMatchObject({ id: amended.id, assessedQuantity: 25, matchesPool: false });
  const stamps = (await t.owner.query("select revision, assessed_quantity, pool_revision from assessments where chain_id = $1 order by revision", [first.chainId])).rows;
  expect(stamps[1]).toMatchObject({ assessed_quantity: stamps[0].assessed_quantity, pool_revision: stamps[0].pool_revision });
  // The amendment is checked against the 25 units of the evidence, not today's 20.
  expect((await failure(mutate(t.db, admin, "assessment.amend", { id: amended.id, reason: "x", groups: [{ quantity: 26, functionalConditionId: opt["functional_condition.working"]! }] }))).status).toBe(400);

  // An assessment dated when the record held 25 is stamped 25, whatever it holds today; one dated before the record existed is refused.
  const backdated = (await mutate<Saved>(t.db, admin, "assessment.create", { itemId: pcs.item.id, assessedAt: whileTwentyFive, groups })).assessment;
  expect(backdated.assessedQuantity).toBe(25);
  expect((await t.owner.query("select pool_revision from assessments where id = $1", [backdated.id])).rows[0].pool_revision).toBeNull();
  const early = await failure(mutate(t.db, admin, "assessment.create", { itemId: pcs.item.id, assessedAt: "2020-01-01T00:00:00.000Z", groups: [{ quantity: 20, functionalConditionId: opt["functional_condition.working"]! }] }));
  expect(early.issues[0]?.path).toBe("assessedAt");

  // Only a new assessment of the 20 units that are there now matches the pool.
  await mutate<Saved>(t.db, admin, "assessment.create", { itemId: pcs.item.id, groups: [{ quantity: 20, functionalConditionId: opt["functional_condition.working"]! }] });
  expect((await row()).assessment).toMatchObject({ assessedQuantity: 20, matchesPool: true });
});

test("N06: renaming an item after the preview stops the submission until the new preview is read", async () => {
  const a = await lab("Token Lab");
  const pc = await make(a, "Preview PC");
  const week = (await mutate<{ inspection: { id: string } }>(t.db, admin, "inspection.open", { labId: a, weekEnding: NOW })).inspection.id;
  await mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
  await mutate(t.db, admin, "inspection.declare", { inspectionId: week, noIncidents: true });
  const preview = await buildWeekReport(t.db, admin, a, NOW);
  expect(preview.blockers).toEqual([]);
  expect((await buildWeekReport(t.db, admin, a, NOW)).token).toBe(preview.token); // reading again changes nothing

  await mutate(t.db, admin, "item.update", { id: pc.item.id, expectedVersion: await version(pc.item.id), name: "Renamed after the preview" });
  const after = await buildWeekReport(t.db, admin, a, NOW);
  expect(after.inspection!.version).toBe(preview.inspection!.version); // nothing on the inspection changed
  expect(after.token).not.toBe(preview.token);
  const refused = await failure(mutate(t.db, admin, "inspection.submit", { inspectionId: week, expectedVersion: preview.inspection!.version, previewToken: preview.token }));
  expect(refused.code).toBe("PREVIEW_CHANGED");
  expect((await t.owner.query("select count(*)::int as n from report_revisions where inspection_id = $1", [week])).rows[0].n).toBe(0);
});

test("N07: an item that changes lab at the very first instant of a period is counted once, and both labs balance", async () => {
  const a = await lab("Boundary A");
  const b = await lab("Boundary B");
  const pump = await make(a, "Boundary pump");
  await existedSince(t, "2026-01-01", pump.item.id);
  const issue = (await t.owner.query("insert into issues (item_id, summary, affected_quantity, first_identified, created_by, created_at) values ($1, 'Seal leaking', 1, '2026-08-20', $2, timestamp '2026-08-20 09:00') returning id", [pump.item.id, admin.id])).rows[0].id;
  await t.owner.query("insert into issue_events (issue_id, kind, quantity, note, actor_id, at) values ($1, 'raised', 1, 'test', $2, timestamp '2026-08-20 09:00')", [issue, admin.id]);
  await mutate(t.db, admin, "item.transfer", { id: pump.item.id, expectedVersion: await version(pump.item.id), toLabId: b });
  // The move is put at exactly 00:00 on 1 September, Kuala Lumpur time: the first instant of the period.
  const boundary = "2026-09-01 00:00:00+08";
  await t.owner.query("update item_state_history set valid_to = $2::timestamptz where item_id = $1 and valid_to is not null and lab_id = $3", [pump.item.id, boundary, a]);
  await t.owner.query("update item_state_history set valid_from = $2::timestamptz where item_id = $1 and valid_to is null", [pump.item.id, boundary]);

  const fromA = (await reconcile(t.db, a, "2026-09-01", "2026-09-30")).issues;
  const fromB = (await reconcile(t.db, b, "2026-09-01", "2026-09-30")).issues;
  expect(fromA).toMatchObject({ opening: 1, transferredOut: 1, transferredIn: 0, closing: 0, balanced: true });
  expect(fromB).toMatchObject({ opening: 0, transferredIn: 1, transferredOut: 0, closing: 1, balanced: true });
  // The month before ends at that same instant: it was still A's, and open, at the end of August.
  expect((await reconcile(t.db, a, "2026-08-01", "2026-08-31")).issues).toMatchObject({ opening: 0, raised: 1, transferredOut: 0, closing: 1, balanced: true });
  expect((await reconcile(t.db, b, "2026-08-01", "2026-08-31")).issues).toMatchObject({ opening: 0, transferredIn: 0, closing: 0, balanced: true });
});

test("N08: event times are taken when the row is written, not when the transaction began", async () => {
  const defaults = (await t.owner.query(`
    select table_name || '.' || column_name as col, column_default from information_schema.columns
    where (table_name, column_name) in (('issue_events','at'), ('work_order_events','at'), ('work_orders','created_at')) order by 1`)).rows;
  expect(defaults.map((row) => [row.col, row.column_default])).toEqual([
    ["issue_events.at", "clock_timestamp()"],
    ["work_order_events.at", "clock_timestamp()"],
    ["work_orders.created_at", "clock_timestamp()"],
  ]);

  // A work order is created in a transaction that began BEFORE the item moved, but writes after the move
  // committed (it had to wait for the item). Its events must be dated after the move, so they belong to the new lab.
  const a = await lab("Clock A");
  const b = await lab("Clock B");
  const rig = await make(a, "Clock rig");
  const blocker = await t.owner.connect();
  await blocker.query("begin");
  await blocker.query("select id from items where id = $1 for update", [rig.item.id]); // someone holds the item
  const creating = mutate<{ workOrder: { id: string } }>(t.db, admin, "workorder.create", { itemId: rig.item.id, title: "Calibrate", priorityId: opt["priority.medium"]!, actionIds: [opt["required_actions.needs_calibration"] ?? opt["required_actions.needs_repair"]!] });
  await new Promise((resolve) => setTimeout(resolve, 500)); // the save has begun and is waiting for the item
  await blocker.query("update items set lab_id = $1 where id = $2", [b, rig.item.id]); // and only now does the item move
  await blocker.query("commit");
  blocker.release();
  await creating;
  const moved = (await t.owner.query("select valid_from from item_state_history where item_id = $1 and valid_to is null", [rig.item.id])).rows[0].valid_from as Date;
  const event = (await t.owner.query("select e.at, e.lab_id, w.created_at from work_order_events e join work_orders w on w.id = e.work_order_id where w.item_id = $1", [rig.item.id])).rows[0];
  expect(event.lab_id).toBe(b);
  expect(event.at.getTime()).toBeGreaterThan(moved.getTime());
  expect(event.created_at.getTime()).toBeGreaterThan(moved.getTime());
});
