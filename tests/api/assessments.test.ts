import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { latestAssessments, listAssessments, type Assessment } from "@/lib/server/assessments";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { listInventory } from "@/lib/server/inventory";
import { addLab, addUser, existedSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string } };
type Saved = { assessment: Assessment };
let t: TestDb;
let lab: string;
let tech: Actor;
let stations: string;
let scope: string;
const opt: Record<string, string> = {};

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const assess = (payload: Record<string, unknown>, actor: Actor = tech) => mutate<Saved>(t.db, actor, "assessment.create", payload);

beforeAll(async () => {
  t = await openTestDb("lr3_assess");
  lab = (await addLab(t, "Electronics")).lab.id;
  tech = await addUser(t, "technician", "Assess Tech", [lab]);
  stations = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Student workstation", tracking: "group", quantity: 25 })).item.id;
  scope = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Oscilloscope", tracking: "individual" })).item.id;
  // These tests date assessments in September; an item can only be assessed at a time when it was registered.
  await existedSince(t, "2026-01-01", stations, scope);
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

describe("the eight fields and seventy options", () => {
  test("are all present, once each", async () => {
    const counts = (await t.owner.query(`
      select field, count(*)::int as n from ref_options
      where field in ('functional_condition','required_actions','physical_condition','issue_types','priority','work_status','availability','recommendation') and seed_key is not null
      group by field order by field`)).rows;
    expect(Object.fromEntries(counts.map((row) => [row.field, row.n]))).toEqual({
      availability: 8, functional_condition: 6, issue_types: 14, physical_condition: 8, priority: 4, recommendation: 10, required_actions: 12, work_status: 8,
    });
    expect(counts.reduce((sum, row) => sum + row.n, 0)).toBe(70);
  });
});

describe("recording an assessment", () => {
  test("a group is assessed in non-overlapping parts, and nothing that was not recorded is filled in", async () => {
    const saved = await assess({
      itemId: stations, scope: "Powered on and booted each unit", notes: "Row C not reached",
      groups: [
        { quantity: 19, functionalConditionId: opt["functional_condition.working"]!, physicalConditionId: opt["physical_condition.good"]! },
        { quantity: 2, functionalConditionId: opt["functional_condition.not_working"]!, note: "No power" },
        { quantity: 3, physicalConditionId: opt["physical_condition.damaged"]!, note: "Cracked bezels, not powered on" },
      ],
      actionIds: [opt["required_actions.needs_repair"]!, opt["required_actions.needs_testing"]!],
      issueTypes: [{ id: opt["issue_types.power_issue"]!, evidence: "confirmed" }, { id: opt["issue_types.display_issue"]!, evidence: "suspected" }],
      recommendationId: opt["recommendation.repair"]!,
    });
    const a = saved.assessment;
    expect(a).toMatchObject({ ref: "ASM-00001", revision: 1, current: true, assessor: "Assess Tech", recommendation: "Repair", scope: "Powered on and booted each unit" });
    expect(a.groups.map((group) => [group.quantity, group.functional, group.physical])).toEqual([[19, "Working", "Good"], [2, "Not Working", null], [3, null, "Damaged"]]);
    expect(a.actions.map((action) => action.label)).toEqual(["Needs Repair", "Needs Testing"]);
    expect(a.issueTypes.map((type) => [type.label, type.evidence])).toEqual([["Power Issue", "confirmed"], ["Display Issue", "suspected"]]);
    // 1 unit was not covered at all: it is simply not in any group
    expect(a.groups.reduce((sum, group) => sum + group.quantity, 0)).toBe(24);
  });

  test("contradictory, empty and impossible assessments are refused by the server", async () => {
    const one = [{ quantity: 1, functionalConditionId: opt["functional_condition.working"]! }];
    expect((await failure(assess({ itemId: scope, groups: [{ quantity: 1 }] }))).issues[0]?.message).toContain("at least one finding");
    expect((await failure(assess({ itemId: scope, groups: one, actionIds: [opt["required_actions.no_action_needed"]!, opt["required_actions.needs_cleaning"]!] }))).issues[0]).toMatchObject({ path: "actionIds", message: "No Action Needed cannot be combined with another choice." });
    expect((await failure(assess({ itemId: scope, groups: one, issueTypes: [{ id: opt["issue_types.no_issue"]! }, { id: opt["issue_types.power_issue"]! }] }))).issues[0]?.path).toBe("issueTypes");
    expect((await failure(assess({ itemId: scope, groups: [{ quantity: 1, physicalConditionId: opt["physical_condition.beyond_repair"]! }] }))).issues[0]?.path).toBe("notes");
    expect((await failure(assess({ itemId: scope, groups: [...one, ...one] }))).issues[0]?.path).toBe("groups");
    expect((await failure(assess({ itemId: stations, groups: [{ quantity: 26, functionalConditionId: opt["functional_condition.working"]! }] }))).issues[0]?.path).toBe("quantity");
    expect((await failure(assess({ itemId: scope, groups: one, assessedAt: new Date(Date.now() + 86_400_000).toISOString() }))).issues[0]?.path).toBe("assessedAt");
    // an option from the wrong list
    expect((await failure(assess({ itemId: scope, groups: [{ quantity: 1, functionalConditionId: opt["physical_condition.good"]! }] }))).issues[0]?.path).toBe("functionalConditionId");
    const gloves = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "supply", name: "Nitrile gloves", quantity: 5, stockUnit: "boxes" })).item.id;
    expect((await failure(assess({ itemId: gloves, groups: one }))).issues[0]?.message).toContain("Supplies are counted");
    expect((await t.owner.query("select count(*)::int as n from assessments where item_id = $1", [scope])).rows[0].n).toBe(0);
  });

  test("someone not assigned to the lab can neither record nor read", async () => {
    const outsider = await addUser(t, "technician", "Assess Outsider", [(await addLab(t, "Elsewhere")).lab.id]);
    expect((await failure(assess({ itemId: scope, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"]! }] }, outsider))).status).toBe(403);
    expect((await failure(listAssessments(t.db, outsider, stations))).status).toBe(403);
  });
});

describe("history and the latest applicable assessment", () => {
  let first: Assessment;

  test("an amendment is a new revision; the earlier one is kept and cannot be amended again", async () => {
    first = (await assess({ itemId: scope, assessedAt: "2026-09-10T02:00:00Z", groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.untested"]! }], notes: "Probe missing" })).assessment;
    const amended = (await mutate<Saved>(t.db, tech, "assessment.amend", {
      id: first.id, reason: "Tested with a borrowed probe",
      groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.intermittent"]!, physicalConditionId: opt["physical_condition.fair"]! }],
      issueTypes: [{ id: opt["issue_types.hardware_issue"]!, evidence: "suspected" }], notes: "Channel 2 drops out",
    })).assessment;
    expect(amended).toMatchObject({ ref: first.ref, chainId: first.chainId, revision: 2, current: true, amendReason: "Tested with a borrowed probe", assessedAt: first.assessedAt });
    expect((await failure(mutate(t.db, tech, "assessment.amend", { id: first.id, reason: "Again", groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"]! }] }))).code).toBe("VERSION_CONFLICT");

    expect((await listAssessments(t.db, tech, scope)).map((entry) => entry.revision)).toEqual([2]);
    const history = await listAssessments(t.db, tech, scope, { history: true });
    expect(history.map((entry) => [entry.revision, entry.current, entry.groups[0]!.functional])).toEqual([[2, true, "Intermittent"], [1, false, "Untested"]]);
  });

  test("the database refuses to rewrite or delete an assessment", async () => {
    await expect(t.owner.query("update assessments set notes = 'changed' where id = $1", [first.id])).rejects.toThrow();
    await expect(t.owner.query("delete from assessments where id = $1", [first.id])).rejects.toThrow();
    await expect(t.owner.query("update assessment_groups set quantity = 2 where assessment_id = $1", [first.id])).rejects.toThrow();
  });

  test("the latest is chosen by assessment time, with a fixed tie-break, and respects a cutoff date", async () => {
    const later = (await assess({ itemId: scope, assessedAt: "2026-09-20T03:00:00Z", groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"]!, physicalConditionId: opt["physical_condition.good"]! }], actionIds: [opt["required_actions.no_action_needed"]!] })).assessment;
    // recorded later, but about an earlier moment: it does not become "the latest"
    await assess({ itemId: scope, assessedAt: "2026-09-15T03:00:00Z", groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.not_working"]! }] });
    const now = (await latestAssessments(t.db, [scope, stations])).get(scope)!;
    expect(now.id).toBe(later.id);
    // condition, action and recommendation all come from that one assessment
    expect([now.groups[0]!.functional, now.groups[0]!.physical, now.actions.map((action) => action.label)]).toEqual(["Working", "Good", ["No Action Needed"]]);
    expect((await latestAssessments(t.db, [scope], "2026-09-16")).get(scope)!.groups[0]!.functional).toBe("Not Working");
    expect((await latestAssessments(t.db, [scope], "2026-09-12")).get(scope)!).toMatchObject({ revision: 2 });
    expect((await latestAssessments(t.db, [scope], "2026-09-01")).get(scope)).toBeUndefined();
    // two assessments at the very same time always come out in the same order
    const same = "2026-09-25T01:00:00Z";
    await assess({ itemId: scope, assessedAt: same, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.unknown"]! }] });
    const second = (await assess({ itemId: scope, assessedAt: same, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.partially_working"]! }] })).assessment;
    for (let i = 0; i < 3; i++) expect((await latestAssessments(t.db, [scope])).get(scope)!.id).toBe(second.id);
  });

  test("renaming or archiving an option later does not change what an assessment says, and does not block amending it", async () => {
    await t.owner.query("update ref_options set label = 'Functional', archived_at = now() where id = $1", [opt["functional_condition.working"]!]);
    const kept = (await listAssessments(t.db, tech, stations))[0]!;
    expect(kept.groups[0]!.functional).toBe("Working");
    // archived: cannot be newly chosen
    expect((await failure(assess({ itemId: scope, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"]! }] }))).issues[0]?.message).toContain("archived");
    // but an assessment that already has it can still be amended without touching that choice
    const amended = (await mutate<Saved>(t.db, tech, "assessment.amend", {
      id: kept.id, reason: "Added the unit that was missed",
      groups: [...kept.groups.map((group) => ({ quantity: group.quantity, functionalConditionId: group.functionalId, physicalConditionId: group.physicalId, note: group.note })), { quantity: 1, functionalConditionId: opt["functional_condition.untested"]! }],
      actionIds: kept.actions.map((action) => action.id), issueTypes: kept.issueTypes.map((type) => ({ id: type.id, evidence: type.evidence })), recommendationId: kept.recommendationId,
    })).assessment;
    expect(amended.groups).toHaveLength(4);
    await t.owner.query("update ref_options set label = 'Working', archived_at = null where id = $1", [opt["functional_condition.working"]!]);
  });
});

describe("the inventory list shows and filters by the latest assessment", () => {
  test("every filter looks at the same, latest assessment; unassessed items are not counted as working", async () => {
    const fresh = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Function generator", tracking: "individual" })).item.id;
    const names = async (query: Parameters<typeof listInventory>[2]) => (await listInventory(t.db, tech, { labId: lab, sort: "name", ...query })).items.map((item) => item.name);
    const all = await listInventory(t.db, tech, { labId: lab, sort: "name" });
    expect(all.items.find((item) => item.id === fresh)!.assessment).toBeNull();
    const scopeRow = all.items.find((item) => item.id === scope)!;
    expect(scopeRow.assessment!.groups).toEqual([{ quantity: 1, functional: "Partially Working", functionalKey: "functional_condition.partially_working", physical: null }]);
    expect(all.items.find((item) => item.id === fresh)!.activeWork).toBe(0);
    expect(all.items.find((item) => item.id === stations)!.assessment!.groups.map((group) => [group.quantity, group.functional])).toEqual([[19, "Working"], [2, "Not Working"], [3, null], [1, "Untested"]]);

    expect(await names({ conditions: ["none"] })).toEqual(["Function generator"]); // the supply is not "unassessed equipment"
    expect(await names({ conditions: [opt["functional_condition.partially_working"]!] })).toEqual(["Oscilloscope"]);
    // the oscilloscope was "Working" in an earlier assessment, but that is not its latest
    expect(await names({ conditions: [opt["functional_condition.working"]!] })).toEqual(["Student workstation"]);
    expect(await names({ conditions: [opt["functional_condition.working"]!, "none"] })).toEqual(["Function generator", "Student workstation"]);
    expect(await names({ issueTypes: [opt["issue_types.power_issue"]!] })).toEqual(["Student workstation"]);
    expect(await names({ actions: [opt["required_actions.needs_repair"]!], conditions: [opt["functional_condition.not_working"]!] })).toEqual(["Student workstation"]);
    // "Working" (workstations) and the hardware issue (an older oscilloscope assessment) never combine across items or assessments
    expect(await names({ conditions: [opt["functional_condition.working"]!], issueTypes: [opt["issue_types.hardware_issue"]!] })).toEqual([]);
    expect((await listInventory(t.db, tech, { labId: lab, conditions: ["none"] })).total).toBe(1);
  });
});

describe("work raised from an assessment", () => {
  test("is linked to it, and only for the same item", async () => {
    const source = (await listAssessments(t.db, tech, stations))[0]!;
    const order = await mutate<{ workOrder: { ref: string } }>(t.db, tech, "workorder.create", { itemId: stations, assessmentId: source.id, title: "Repair two power supplies", actionIds: [opt["required_actions.needs_repair"]!], priorityId: opt["priority.high"]! });
    expect((await listAssessments(t.db, tech, stations))[0]!.workOrders).toEqual([order.workOrder.ref]);
    expect((await failure(mutate(t.db, tech, "workorder.create", { itemId: scope, assessmentId: source.id, title: "Wrong item", actionIds: [opt["required_actions.needs_repair"]!], priorityId: opt["priority.high"]! }))).issues[0]?.path).toBe("assessmentId");
  });
});