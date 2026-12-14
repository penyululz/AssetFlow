/**
 * The failure scenarios of the second audit round (B03 to B09, A01, A02, A04), against a real database.
 * The save-lifecycle findings (B01, B02, A03, A05, A06) are in the browser's code and are not covered here.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fridayOnOrAfter as weekOf_, nextFriday as weekAfter_, todayIn as today_ } from "@/lib/domain/weeks";
import type { Actor } from "@/lib/server/auth";
import { snapshot } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { getWeek } from "@/lib/server/inspections";
import { listInventory } from "@/lib/server/inventory";
import { listIssues } from "@/lib/server/issues";
import { buildPeriodReport } from "@/lib/server/period";
import { buildWeekReport, reportHistory } from "@/lib/server/reports";
import { listTransfers } from "@/lib/server/transfers";
import { addLab, failure, addUser, existedSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number; tag: string } };
type Opened = { inspection: { id: string } };
let t: TestDb;
let admin: Actor;
let tech: Actor;
const opt: Record<string, string> = {};
const SEP = "2026-09-11";
// The reporting week in progress today. (It was a fixed date once, and the tests stopped passing the day that week ended.)
const NOW = weekOf_(today_());

const lab = async (name: string) => (await addLab(t, name)).lab.id;
const make = (labId: string, name: string, quantity?: number) =>
  mutate<One>(t.db, admin, "item.create", quantity ? { labId, kind: "equipment", name, tracking: "group", quantity } : { labId, kind: "equipment", name, tracking: "individual" });
const openWeek = async (labId: string, weekEnding: string) => (await mutate<Opened>(t.db, admin, "inspection.open", { labId, weekEnding })).inspection.id;
const working = (quantity: number) => [{ quantity, presence: "present", condition: "working" }];
const move = async (item: One, toLabId: string) => {
  const version = (await t.owner.query("select version from items where id = $1", [item.item.id])).rows[0].version;
  return mutate(t.db, admin, "item.transfer", { id: item.item.id, expectedVersion: version, toLabId });
};

beforeAll(async () => {
  t = await openTestDb("lr3_round2");
  admin = t.admin;
  tech = await addUser(t, "technician", "Round Tech");
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

describe("B03: what a week had to cover is what the lab had then", () => {
  test("equipment added later is not required in an earlier week; equipment that has since moved still is, with its quantity then", async () => {
    const a = await lab("Roster A");
    const b = await lab("Roster B");
    const old = await make(a, "Old bench", 10);
    const mover = await make(a, "Mover");
    await existedSince(t, "2026-01-01", old.item.id, mover.item.id);
    const fresh = await make(a, "Bought in October"); // exists from now only

    const september = await getWeek(t.db, admin, a, SEP);
    expect(september.rows.map((row) => row.item.name)).toEqual(["Old bench", "Mover"]);
    expect((await getWeek(t.db, admin, a, NOW)).rows.map((row) => row.item.name)).toEqual(["Old bench", "Mover", "Bought in October"]);

    // After September: the group shrinks and the other item moves away, unchecked.
    await mutate(t.db, admin, "item.update", { id: old.item.id, expectedVersion: old.item.version, name: "Old bench", quantity: 6 });
    await move(mover, b);
    const later = await getWeek(t.db, admin, a, SEP);
    expect(later.rows.map((row) => [row.item.name, row.item.quantity, row.since])).toEqual([
      ["Old bench", 10, "now holds 6 (it held 10 then)"],
      ["Mover", 1, "has since moved to another lab"],
    ]);
    expect(later.progress).toMatchObject({ items: 2, units: 11 });
    expect((await getWeek(t.db, admin, b, SEP)).rows).toEqual([]); // it was not B's in September
    expect((await getWeek(t.db, admin, b, NOW)).rows.map((row) => row.item.name)).toEqual(["Mover"]);

    // The September week cannot be submitted while the moved item is unchecked, and it can still be recorded for that week.
    const week = await openWeek(a, SEP);
    await mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: old.item.id, groups: working(10) });
    const report = await buildWeekReport(t.db, admin, a, SEP);
    expect(report.blockers.filter((gap) => gap.step === 1).map((gap) => gap.message)).toEqual([expect.stringContaining("Mover: not checked this week")]);
    expect(report.availability).toMatchObject({ eligibleUnits: 11, workingUnits: 10 });
    await mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: mover.item.id, groups: working(1) });
    expect((await buildWeekReport(t.db, admin, a, SEP)).availability).toMatchObject({ eligibleUnits: 11, workingUnits: 11, percent: 100 });
    // equipment that did not exist then cannot be recorded for that week
    expect((await failure(mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: fresh.item.id, groups: working(1) }))).issues[0]?.path).toBe("itemId");
  });
});

describe("B04: an item's past stays with the lab it happened in", () => {
  test("an issue raised in one lab does not move into another lab's earlier report when the item is transferred", async () => {
    const a = await lab("History A");
    const b = await lab("History B");
    const pump = await make(a, "Pump");
    await existedSince(t, "2026-01-01", pump.item.id);
    // Raised in A on 8 September (written straight into the test database so it can carry that date).
    const issue = (await t.owner.query("insert into issues (item_id, summary, affected_quantity, first_identified, created_by) values ($1, 'Seal leaking', 1, '2026-09-08', $2) returning id", [pump.item.id, admin.id])).rows[0].id;
    await t.owner.query("insert into issue_events (issue_id, kind, quantity, note, actor_id, at) values ($1, 'raised', 1, 'Seal leaking', $2, '2026-09-08 09:00+08')", [issue, admin.id]);
    expect((await t.owner.query("select lab_id from issue_events where issue_id = $1", [issue])).rows[0].lab_id).toBe(a); // stamped by the database

    await move(pump, b); // today, some months after September
    // The month the move happens in is whatever month today is, so the test does not depend on the date it runs.
    const now = today_();
    const monthStart = `${now.slice(0, 8)}01`;
    const monthEnd = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const period = (labId: string, from: string, to: string) => buildPeriodReport(t.db, admin, labId, from, to);
    const sepA = await period(a, "2026-09-01", "2026-09-30");
    const sepB = await period(b, "2026-09-01", "2026-09-30");
    expect(sepA.issues).toMatchObject({ opening: 0, raised: 1, transferredOut: 0, closing: 1, balanced: true });
    expect(sepB.issues).toMatchObject({ opening: 0, raised: 0, transferredIn: 0, closing: 0, balanced: true });
    const monthA = await period(a, monthStart, monthEnd);
    const monthB = await period(b, monthStart, monthEnd);
    expect(monthA.issues).toMatchObject({ opening: 1, raised: 0, transferredOut: 1, closing: 0, balanced: true });
    expect(monthB.issues).toMatchObject({ opening: 0, transferredIn: 1, closing: 1, balanced: true });
    expect(monthB.issues.rows[0]).toMatchObject({ summary: "Seal leaking", movedIn: 1, raisedInPeriod: false });

    // The weekly report of the September Friday in A still lists it; B's does not.
    expect((await buildWeekReport(t.db, admin, a, SEP)).issues.map((entry) => entry.summary)).toEqual(["Seal leaking"]);
    expect((await buildWeekReport(t.db, admin, a, SEP)).activity!.map((line) => line.kind)).toEqual(["issue_raised"]);
    expect((await buildWeekReport(t.db, admin, b, SEP)).issues).toEqual([]);
    expect((await buildWeekReport(t.db, admin, b, NOW)).issues.map((entry) => entry.summary)).toEqual(["Seal leaking"]);
  });
});

describe("B05: a report is read from one state of the database", () => {
  test("report reads run in a read-only snapshot, and concurrent writes to a week never surface as a raw database error", async () => {
    const a = await lab("Snapshot Lab");
    const items = await Promise.all(["One", "Two", "Three"].map((name) => make(a, `Snap ${name}`)));
    const week = await openWeek(a, NOW);
    await expect(snapshot(t.db, (tx) => buildWeekReport(tx, admin, a, NOW))).resolves.toMatchObject({ weekEnding: NOW });
    await expect(snapshot(t.db, (tx) => tx.execute("update labs set name = name" as never))).rejects.toThrow(); // read only
    for (const entry of items) await mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: entry.item.id, groups: working(1) });
    await mutate(t.db, admin, "inspection.declare", { inspectionId: week, noIncidents: true });
    const preview = await buildWeekReport(t.db, admin, a, NOW);
    // A submit and two changes to the same week at once: each ends as a success or a clear refusal.
    const results = await Promise.allSettled([
      mutate(t.db, admin, "inspection.submit", { inspectionId: week, expectedVersion: preview.inspection!.version, previewToken: preview.token }),
      mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: items[0]!.item.id, expectedRevision: 1, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "Dead" }] }),
      move(items[2]!, await lab("Snapshot Elsewhere")),
    ]);
    for (const result of results) if (result.status === "rejected") expect(result.reason).toBeInstanceOf(AppError);
    const stored = (await t.owner.query("select snapshot from report_revisions where inspection_id = $1", [week])).rows[0]?.snapshot;
    // If it was stored, it is exactly the report that was previewed.
    if (stored) expect(stored.token).toBe(preview.token);
  });
});

describe("B06 and B07: lists page all the way, and references keep every digit", () => {
  test("report history continues exactly after the last row, including reports that share a week", async () => {
    const labs = [await lab("Page A"), await lab("Page B"), await lab("Page C")];
    for (const id of labs) {
      const week = await openWeek(id, NOW);
      await mutate(t.db, admin, "inspection.declare", { inspectionId: week, noIncidents: true });
      const report = await buildWeekReport(t.db, admin, id, NOW);
      await mutate(t.db, admin, "inspection.submit", { inspectionId: week, expectedVersion: report.inspection!.version });
    }
    const mine = (rows: { labId: string }[]) => rows.filter((row) => labs.includes(row.labId));
    const all = mine(await reportHistory(t.db, admin));
    expect(all).toHaveLength(3);
    const seen: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const rows = await reportHistory(t.db, admin, undefined, { after, limit: 2 });
      if (rows.length === 0) break;
      seen.push(...rows.map((row) => `${row.inspectionId}:${row.revision}`));
      const last = rows.at(-1)!;
      after = `${last.weekEnding}|${last.inspectionId}|${last.revision}`;
    }
    const everything = (await reportHistory(t.db, admin)).map((row) => `${row.inspectionId}:${row.revision}`);
    expect(seen).toEqual(everything); // nothing skipped, nothing repeated, same order
  });

  test("the 100,000th issue and transfer have their own reference", async () => {
    const a = await lab("Big A");
    const b = await lab("Big B");
    const item = await make(a, "Numbered", 5);
    await t.owner.query("alter table issues alter column number restart with 99999");
    await t.owner.query("alter table transfer_orders alter column number restart with 99999");
    for (const summary of ["first", "second", "third"]) await mutate(t.db, admin, "issue.create", { itemId: item.item.id, summary, issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1, firstIdentified: null });
    expect((await listIssues(t.db, admin, { itemId: item.item.id })).map((issue) => issue.ref)).toEqual(["ISS-99999", "ISS-100000", "ISS-100001"]);
    for (let i = 0; i < 2; i++) await mutate(t.db, admin, "transfer.dispatch", { fromLabId: a, toLabId: b, lines: [{ itemId: item.item.id, quantity: 1 }] });
    const found = (await listTransfers(t.db, admin)).transfers.filter((order) => order.fromLab.id === a);
    expect(found.map((order) => [order.ref, order.cursorNumber])).toEqual([["TR-100000", 100000], ["TR-99999", 99999]]);
  });
});

describe("B08: confirming unchanged confirms what was on the screen", () => {
  test("if the earlier result is corrected in the meantime, the confirmation is refused and nothing is copied", async () => {
    const a = await lab("Confirm Lab");
    const scope = await make(a, "Scope");
    await existedSince(t, "2026-01-01", scope.item.id);
    const last = await openWeek(a, "2026-10-02");
    await mutate(t.db, admin, "inspection.observe", { inspectionId: last, itemId: scope.item.id, groups: working(1) });
    const week = await openWeek(a, NOW);
    const shown = (await getWeek(t.db, admin, a, NOW)).rows[0]!.previous!;
    expect(shown.groups[0]).toMatchObject({ condition: "working" });
    // someone corrects last week after this screen was loaded
    await mutate(t.db, admin, "inspection.observe", { inspectionId: last, itemId: scope.item.id, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "No trace" }] });
    const confirm = (sourceObservationIds: string[]) => mutate(t.db, admin, "inspection.confirmUnchanged", { inspectionId: week, items: [{ itemId: scope.item.id, expectedRevision: 0, sourceObservationIds }] });
    expect((await failure(confirm(shown.groups.map((group) => group.id)))).code).toBe("SOURCE_CHANGED");
    expect((await getWeek(t.db, admin, a, NOW)).rows[0]!.current).toBeNull();
    // after looking at the corrected result, confirming that one works and copies it
    const again = (await getWeek(t.db, admin, a, NOW)).rows[0]!.previous!;
    await confirm(again.groups.map((group) => group.id));
    expect((await getWeek(t.db, admin, a, NOW)).rows[0]!.current!.groups[0]).toMatchObject({ condition: "not_working", note: "No trace" });
  });
});

describe("B09: what is submitted is what was previewed", () => {
  test("a result, an answer or an issue that changes after the preview stops the submission until the new preview is read", async () => {
    const a = await lab("Preview Lab");
    const pc = await make(a, "Preview PC");
    await mutate(t.db, admin, "assignment.set", { userId: tech.id, labIds: [a] });
    const actor = (await import("@/lib/server/auth")).loadActor;
    const technician = (await actor(t.db, tech.id))!;
    const week = await openWeek(a, NOW);
    await mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: pc.item.id, groups: working(1) });
    await mutate(t.db, admin, "inspection.declare", { inspectionId: week, noIncidents: true });
    const preview = await buildWeekReport(t.db, admin, a, NOW);
    expect(preview.blockers).toEqual([]);
    const submit = (from: { inspection: { version: number } | null; token?: string }) =>
      mutate(t.db, admin, "inspection.submit", { inspectionId: week, expectedVersion: from.inspection!.version, previewToken: from.token });

    // someone else changes a result: the inspection's version moves, so the previewed version is refused
    await mutate(t.db, technician, "inspection.observe", { inspectionId: week, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "No power" }] });
    expect((await failure(submit(preview))).code).toBe("VERSION_CONFLICT");

    // an issue is raised: nothing on the inspection changes, but the report's content does
    const second = await buildWeekReport(t.db, admin, a, NOW);
    await mutate(t.db, technician, "issue.create", { itemId: pc.item.id, summary: "Power supply", issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1, firstIdentified: null });
    const third = await buildWeekReport(t.db, admin, a, NOW);
    expect(third.inspection!.version).toBe(second.inspection!.version);
    expect(third.token).not.toBe(second.token);
    expect((await failure(submit(second))).code).toBe("PREVIEW_CHANGED");
    expect((await t.owner.query("select count(*)::int as n from report_revisions where inspection_id = $1", [week])).rows[0].n).toBe(0);
    const done = await mutate<{ revision: number }>(t.db, admin, "inspection.submit", { inspectionId: week, expectedVersion: third.inspection!.version, previewToken: third.token }).catch((error: AppError) => error);
    // the "nothing to report" declaration lapsed when the issue was raised, so the report is submittable as it now reads
    expect(done).toMatchObject({ revision: 1 });
    expect((await t.owner.query("select snapshot->>'token' as token from report_revisions where inspection_id = $1", [week])).rows[0].token).toBe(third.token);
  });
});

describe("A01, A02, A04: assessments and the pool they describe", () => {
  test("an assessment is stamped with the pool it was made against, and stops establishing availability when the pool changes", async () => {
    const a = await lab("Pool Lab");
    const pool = await make(a, "Workstation", 15);
    await mutate(t.db, admin, "assessment.create", {
      itemId: pool.item.id,
      groups: [{ quantity: 10, functionalConditionId: opt["functional_condition.working"] }, { quantity: 5, functionalConditionId: opt["functional_condition.not_working"] }],
    });
    const row = async () => (await listInventory(t.db, admin, { labId: a })).items.find((item) => item.id === pool.item.id)!;
    expect((await row()).assessment).toMatchObject({ assessedQuantity: 15, matchesPool: true });
    const changes = async () => (await t.owner.query("select count(*)::int as n from changes where entity = 'item' and entity_id = $1", [pool.item.id])).rows[0].n as number;
    const before = await changes();
    await mutate(t.db, admin, "item.update", { id: pool.item.id, expectedVersion: pool.item.version, name: "Workstation", quantity: 10 });
    expect((await row()).assessment).toMatchObject({ assessedQuantity: 15, matchesPool: false });
    // A04: an assessment tells open screens that the item changed
    const mid = await changes();
    await mutate(t.db, admin, "assessment.create", { itemId: pool.item.id, groups: [{ quantity: 10, functionalConditionId: opt["functional_condition.working"] }] });
    expect(await changes()).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(before);
    expect((await row()).assessment).toMatchObject({ assessedQuantity: 10, matchesPool: true });
  });

  test("amending an assessment while work is raised from it, and assessing during an inspection write, never deadlock", async () => {
    const a = await lab("Lock Lab");
    const item = await make(a, "Locked scope");
    const week = await openWeek(a, NOW);
    type Saved = { assessment: { id: string } };
    let current = (await mutate<Saved>(t.db, admin, "assessment.create", { itemId: item.item.id, inspectionId: week, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.untested"] }] })).assessment.id;
    for (let round = 0; round < 4; round++) {
      const results = await Promise.allSettled([
        mutate<Saved>(t.db, admin, "assessment.amend", { id: current, reason: `Round ${round}`, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"] }] }),
        mutate(t.db, admin, "workorder.create", { itemId: item.item.id, assessmentId: current, title: `Job ${round}`, actionIds: [opt["required_actions.needs_testing"]], priorityId: opt["priority.low"] }),
        mutate(t.db, admin, "inspection.observe", { inspectionId: week, itemId: item.item.id, expectedRevision: round, groups: working(1) }),
        mutate(t.db, admin, "assessment.create", { itemId: item.item.id, inspectionId: week, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.unknown"] }] }),
      ]);
      expect(results.map((result) => (result.status === "rejected" ? String(result.reason) : "ok"))).toEqual(["ok", "ok", "ok", "ok"]);
      current = (results[0] as PromiseFulfilledResult<Saved>).value.assessment.id;
    }
  });
});
