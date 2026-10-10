/** Assessment extras: evidence attached to an assessment, one finding for many items, and the assessment in the weekly report. */
import { mkdtempSync, rmSync } from "node:fs";
import { fridayOnOrAfter as weekOf_, nextFriday as weekAfter_, todayIn as today_ } from "@/lib/domain/weeks";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { listAssessments, type Assessment } from "@/lib/server/assessments";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { reportToExcel } from "@/lib/server/export";
import { requireFileRead, storeFile } from "@/lib/server/files";
import { buildWeekReport } from "@/lib/server/reports";
import { addLab, addUser, existedSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number; quantity: number } };
const reviewed = (...made: One[]) => made.map((entry) => ({ id: entry.item.id, expectedVersion: entry.item.version, expectedQuantity: entry.item.quantity }));
type Saved = { assessment: Assessment };
let t: TestDb;
let lab: string;
let tech: Actor;
let colleague: Actor;
let outsider: Actor;
let dir: string;
const opt: Record<string, string> = {};
const png = (seed: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, seed)]);

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const make = (name: string, quantity?: number) =>
  mutate<One>(t.db, t.admin, "item.create", quantity ? { labId: lab, kind: "equipment", name, tracking: "group", quantity } : { labId: lab, kind: "equipment", name, tracking: "individual" });
const working = (quantity: number) => [{ quantity, functionalConditionId: opt["functional_condition.working"]! }];

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_extras");
  lab = (await addLab(t, "Evidence Lab")).lab.id;
  const elsewhere = (await addLab(t, "Elsewhere")).lab.id;
  tech = await addUser(t, "technician", "Evidence Tech", [lab]);
  colleague = await addUser(t, "technician", "Evidence Colleague", [lab]);
  outsider = await addUser(t, "technician", "Evidence Outsider", [elsewhere]);
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("evidence is attached without amending, stays through amendments, and is never deleted", async () => {
  const scope = await make("Scope with cracked screen");
  const first = (await mutate<Saved>(t.db, tech, "assessment.create", { itemId: scope.item.id, groups: [{ quantity: 1, physicalConditionId: opt["physical_condition.damaged"]! }], notes: "Screen cracked" })).assessment;
  expect(first.attachments).toEqual([]);
  const photo = await storeFile(t.db, tech, { name: "crack.png", bytes: png(1), purpose: "assessment" });
  // before it is attached, a colleague in the same lab cannot open it; afterwards anyone who may see the lab can
  expect((await failure(requireFileRead(t.db, colleague, photo.id))).status).toBe(403);

  const attached = (await mutate<Saved>(t.db, tech, "assessment.attach", { assessmentId: first.id, fileId: photo.id, caption: "Crack, lower left" })).assessment;
  expect(attached.revision).toBe(1); // not an amendment
  expect(attached.attachments).toEqual([expect.objectContaining({ fileId: photo.id, name: "crack.png", mime: "image/png", caption: "Crack, lower left", addedBy: "Evidence Tech" })]);
  await requireFileRead(t.db, colleague, photo.id);
  expect((await failure(requireFileRead(t.db, outsider, photo.id))).status).toBe(403);

  // the same file twice, someone else's upload, a file kept for another purpose, and someone outside the lab are refused
  expect((await failure(mutate(t.db, tech, "assessment.attach", { assessmentId: first.id, fileId: photo.id }))).issues[0]?.message).toContain("already attached");
  const theirs = await storeFile(t.db, colleague, { name: "theirs.png", bytes: png(2), purpose: "assessment" });
  expect((await failure(mutate(t.db, tech, "assessment.attach", { assessmentId: first.id, fileId: theirs.id }))).issues[0]?.path).toBe("fileId");
  const mine = await storeFile(t.db, outsider, { name: "mine.png", bytes: png(3), purpose: "assessment" });
  expect((await failure(mutate(t.db, outsider, "assessment.attach", { assessmentId: first.id, fileId: mine.id }))).status).toBe(403);

  // amending the findings keeps the evidence on the assessment
  const amended = (await mutate<Saved>(t.db, tech, "assessment.amend", { id: first.id, reason: "Also checked function", groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.working"]!, physicalConditionId: opt["physical_condition.damaged"]! }], notes: "Screen cracked" })).assessment;
  expect(amended.revision).toBe(2);
  expect(amended.attachments.map((entry) => entry.fileId)).toEqual([photo.id]);
  // attaching through the old revision's ID still lands on the assessment
  const second = (await mutate<Saved>(t.db, colleague, "assessment.attach", { assessmentId: first.id, fileId: theirs.id })).assessment;
  expect(second).toMatchObject({ id: amended.id, revision: 2 });
  expect(second.attachments).toHaveLength(2);

  // removal needs a reason, hides it, and keeps the file and the record
  const target = second.attachments[0]!;
  expect((await failure(mutate(t.db, tech, "assessment.detach", { id: target.id }))).issues[0]?.path).toBe("reason");
  const after = (await mutate<Saved>(t.db, tech, "assessment.detach", { id: target.id, reason: "Wrong item photographed" })).assessment;
  expect(after.attachments.map((entry) => entry.fileId)).toEqual([theirs.id]);
  expect((await failure(mutate(t.db, tech, "assessment.detach", { id: target.id, reason: "again" }))).code).toBe("ALREADY_REMOVED");
  const kept = (await t.owner.query("select removed_at is not null as removed, remove_reason, (select count(*)::int from files where id = $2) as files from assessment_attachments where id = $1", [target.id, photo.id])).rows[0];
  expect(kept).toEqual({ removed: true, remove_reason: "Wrong item photographed", files: 1 });
  expect((await t.owner.query("select count(*)::int as n from audit_events where action in ('assessment.attach','assessment.detach') and lab_id = $1", [lab])).rows[0].n).toBe(3);
});

test("one finding for many items: every unit of each, all saved or none", async () => {
  const chairs = await make("Lab stool", 12);
  const lamp = await make("Bench lamp");
  const gloves = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "supply", name: "Gloves", quantity: 3, stockUnit: "boxes" });
  const bulk = (payload: Record<string, unknown>, actor: Actor = tech) => mutate<{ assessed: number }>(t.db, actor, "assessment.bulk", payload);
  const count = async () => (await t.owner.query("select count(*)::int as n from assessments where item_id = any($1::uuid[])", [[chairs.item.id, lamp.item.id, gloves.item.id]])).rows[0].n as number;

  expect((await failure(bulk({ items: [] }))).issues[0]?.path).toBe("itemIds");
  expect((await failure(bulk({ items: reviewed(chairs, lamp) }))).issues[0]?.message).toContain("at least one finding"); // nothing is assumed
  expect((await failure(bulk({ items: reviewed(chairs), functionalConditionId: opt["functional_condition.working"] }, outsider))).status).toBe(403);
  // one item in the selection cannot be assessed: nothing is recorded for any of them, and it is named
  const mixed = await failure(bulk({ items: reviewed(chairs, gloves, lamp), functionalConditionId: opt["functional_condition.working"] }));
  expect(mixed.message).toContain(gloves.item.tag);
  expect(mixed.message).toContain("Nothing was recorded for any of the items.");
  expect(await count()).toBe(0);

  // G06: the group grew after the person looked at it. Nothing is recorded for any item, and the item is named.
  await mutate(t.db, t.admin, "item.update", { id: chairs.item.id, expectedVersion: chairs.item.version, name: "Lab stool", quantity: 15 });
  const stale = await failure(bulk({ items: reviewed(chairs, lamp), functionalConditionId: opt["functional_condition.working"] }));
  expect(stale.code).toBe("VERSION_CONFLICT");
  expect(stale.message).toContain("it now holds 15 units, not the 12 you reviewed");
  expect(await count()).toBe(0);
  expect((await failure(bulk({ items: reviewed(lamp, lamp), functionalConditionId: opt["functional_condition.working"] }))).issues[0]?.message).toBe("An item is listed twice.");
  chairs.item.version = (await t.owner.query("select version from items where id = $1", [chairs.item.id])).rows[0].version;
  chairs.item.quantity = 15;
  const done = await bulk({ items: reviewed(chairs, lamp), functionalConditionId: opt["functional_condition.working"], physicalConditionId: opt["physical_condition.good"], notes: "Walk-round, row B" });
  expect(done.assessed).toBe(2);
  const stools = (await listAssessments(t.db, tech, chairs.item.id))[0]!;
  expect(stools).toMatchObject({ assessedQuantity: 15, notes: "Walk-round, row B", assessor: "Evidence Tech" });
  expect(stools.groups).toEqual([expect.objectContaining({ quantity: 15, functional: "Working", physical: "Good" })]);
  expect((await listAssessments(t.db, tech, lamp.item.id))[0]!.groups[0]).toMatchObject({ quantity: 1 });
  expect((await failure(bulk({ items: Array.from({ length: 201 }, (_, index) => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, expectedVersion: 1, expectedQuantity: 1 })), functionalConditionId: opt["functional_condition.working"] }))).issues[0]?.path).toBe("itemIds");
});

test("the weekly report shows the assessment that applied at the end of that week, and says when there is none", async () => {
  const pc = await make("Report PC");
  const unassessed = await make("Never assessed");
  const group = await make("Report monitors", 4);
  await existedSince(t, "2026-01-01", pc.item.id, unassessed.item.id, group.item.id);
  await mutate(t.db, tech, "assessment.create", { itemId: pc.item.id, assessedAt: "2026-09-08T02:00:00Z", groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.not_working"]!, note: "No power" }], actionIds: [opt["required_actions.needs_repair"]!], issueTypes: [{ id: opt["issue_types.power_issue"]!, evidence: "confirmed" }], recommendationId: opt["recommendation.repair"]! });
  await mutate(t.db, tech, "assessment.create", { itemId: pc.item.id, assessedAt: "2026-09-22T02:00:00Z", groups: working(1) }); // after the week in question
  await mutate(t.db, tech, "assessment.create", { itemId: group.item.id, assessedAt: "2026-09-09T02:00:00Z", groups: [{ quantity: 3, functionalConditionId: opt["functional_condition.working"]! }] });

  const september = await buildWeekReport(t.db, t.admin, lab, "2026-09-11");
  const lines = Object.fromEntries((september.assessments ?? []).map((line) => [line.itemName, line]));
  expect(Object.keys(lines).sort()).toEqual(["Report PC", "Report monitors"]); // the unassessed item is absent, not filled in
  expect(lines["Report PC"]).toMatchObject({ groups: [{ quantity: 1, functional: "Not Working", physical: null, note: "No power" }], actions: ["Needs Repair"], issueTypes: ["Power Issue (confirmed)"], recommendation: "Repair", poolChanged: false });
  expect(lines["Report monitors"]!.groups).toEqual([{ quantity: 3, functional: "Working", physical: null, note: null }]); // the fourth unit is not made up

  // a later week picks up the later assessment
  const later = await buildWeekReport(t.db, t.admin, lab, "2026-09-25");
  expect(later.assessments!.find((line) => line.itemName === "Report PC")!.groups[0]).toMatchObject({ functional: "Working" });

  // it is part of what a preview shows, so a new assessment changes the preview's identity
  const before = (await buildWeekReport(t.db, t.admin, lab, weekOf_(today_()))).token;
  await mutate(t.db, tech, "assessment.create", { itemId: unassessed.item.id, groups: working(1) });
  expect((await buildWeekReport(t.db, t.admin, lab, weekOf_(today_()))).token).not.toBe(before);

  // and it is in the Excel export, as its own sheet, with "not recorded" spelt out
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  const meta = { ref: september.ref, lab: "Evidence Lab", weekEnding: "2026-09-11", revision: 1, submittedBy: "x", submittedAt: "2026-09-11T10:00:00Z", status: "submitted" } as never;
  await book.xlsx.load((await reportToExcel(meta, september)) as never);
  const sheet = book.getWorksheet("Assessments")!;
  const text = sheet.getSheetValues().flat().join(" | ");
  expect(text).toContain("Report PC");
  expect(text).toContain("1: Not Working, physical condition not recorded");
});
