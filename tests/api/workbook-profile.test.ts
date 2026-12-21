/** Brand, asset number and person in charge in the workbook import and in the exports. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { reportToExcel } from "@/lib/server/reports/export";
import { storeFile } from "@/lib/server/files";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import type { Person } from "@/lib/server/sites/people";
import { buildWeekReport, getRevision } from "@/lib/server/reports/reports";
import type { ImportResult, WorkbookPreview } from "@/lib/server/workbooks/workbook-import";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let lab: string;
let dir: string;

type Line = [item: string, assetNumber?: string | null, person?: string | null, ownTag?: false];
const NEW_HEAD = ["Item ID", "Room", "Equipment type", "Equipment / item", "Baseline quantity", "Brand / model", "Asset ID", "Asset number", "Person in charge", "Active"];
const OLD_HEAD = ["Item ID", "Room", "Equipment type", "Equipment / item", "Baseline quantity", "Brand / model", "Asset ID", "Active"];

let tags = 0;
/** A register-only workbook for the room ROOM-P. */
async function register(lines: Line[], withNewColumns = true) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("ITEM REGISTER");
  sheet.getRow(1).values = withNewColumns ? NEW_HEAD : OLD_HEAD;
  lines.forEach(([item, number, person, ownTag], index) => {
    sheet.getRow(2 + index).values = withNewColumns
      ? [`ITM-${index}`, "ROOM-P", "Laptop", item, 1, "Acer", ownTag === false ? null : `PRO-${++tags}`, number ?? null, person ?? null, "Yes"]
      : [`ITM-${index}`, "ROOM-P", "Laptop", item, 1, "Acer", `PRO-${++tags}`, "Yes"];
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}
const send = async (lines: Line[], withNewColumns = true) => (await storeFile(t.db, t.admin, { name: "register.xlsx", bytes: await register(lines, withNewColumns), purpose: "import" })).id;
async function runJob<R>(kind: string, payload: unknown): Promise<R> {
  const { job } = await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind, payload });
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  expect(done).toMatchObject({ status: "done", error: null });
  return done.result as R;
}
const preview = async (fileId: string) => runJob<WorkbookPreview>("workbook.read", { fileId });
const commit = async (fileId: string) => runJob<ImportResult>("workbook.import", { fileId, rooms: { "ROOM-P": lab }, weeks: {} });
const personCount = async () => (await t.owner.query("select count(*)::int as n from people")).rows[0].n as number;
const itemRow = async (name: string) =>
  (await t.owner.query("select i.asset_number, i.person_id, i.brand from items i join item_names n on n.id = i.name_id where i.lab_id = $1 and n.name = $2", [lab, name])).rows[0] as { asset_number: string | null; person_id: string | null; brand: string | null } | undefined;
const addPerson = async (name: string) => (await mutate<{ person: Person }>(t.db, t.admin, "person.create", { name })).person;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-profile-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_workbook_profile");
  lab = (await addLab(t, "Profile Lab")).lab.id;
  await t.owner.query("update labs set code = 'ROOM-P' where id = $1", [lab]);
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a workbook without the new columns imports as before", async () => {
  const fileId = await send([["Old laptop"]], false);
  const shown = await preview(fileId);
  expect(shown.newPeople).toEqual([]);
  expect(shown.problemCount).toBe(0);
  expect(await commit(fileId)).toMatchObject({ created: 1 });
  expect(await itemRow("Old laptop")).toMatchObject({ asset_number: null, person_id: null });
});

test("person names match case- and space-insensitively", async () => {
  const aisyah = await addPerson("Aisyah binti Ali");
  const fileId = await send([["Matched laptop", null, "aisyah  BINTI ali"]]);
  expect((await preview(fileId)).newPeople).toEqual([]);
  await commit(fileId);
  expect((await itemRow("Matched laptop"))!.person_id).toBe(aisyah.id);
  expect(await personCount()).toBe(1);
});

test("an unknown name is listed in the preview and created only on commit", async () => {
  const before = await personCount();
  const fileId = await send([["Zul laptop", null, "Zul Hakim"], ["Zul second laptop", null, "zul  hakim"]]);
  const shown = await preview(fileId);
  expect(shown.newPeople).toEqual(["Zul Hakim"]);
  expect(await personCount()).toBe(before);
  await commit(fileId);
  expect(await personCount()).toBe(before + 1);
  const made = (await t.owner.query("select id from people where name = 'Zul Hakim'")).rows[0].id as string;
  expect((await itemRow("Zul laptop"))!.person_id).toBe(made);
  expect((await itemRow("Zul second laptop"))!.person_id).toBe(made);
});

test("a name matching only an inactive person makes the row a problem", async () => {
  const hana = await addPerson("Hana Razak");
  await mutate(t.db, t.admin, "person.activate", { id: hana.id, expectedVersion: hana.version, active: false });
  const before = await personCount();
  const fileId = await send([["Hana laptop", null, "hana  razak"]]);
  const shown = await preview(fileId);
  expect(shown.problems.map((problem) => problem.message)).toContain("Hana Razak is inactive. Make them active, or change the name.");
  expect(shown.newPeople).toEqual([]);
  const done = await commit(fileId);
  expect(done.created).toBe(0);
  expect(done.skipped.map((one) => one.reason).join(" ")).toContain("is inactive. Make them active, or change the name.");
  expect(await itemRow("Hana laptop")).toBeUndefined();
  expect(await personCount()).toBe(before);
});

test("an inactive person is not checked for a row that reuses an existing record", async () => {
  await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Existing Hana laptop", tracking: "individual" });
  const shown = await preview(await send([["Existing Hana laptop", null, "Hana Razak", false]]));
  expect(shown.problems.map((problem) => problem.message)).not.toContain("Hana Razak is inactive. Make them active, or change the name.");
  expect(shown.newPeople).toEqual([]);
});

test("a re-import where the item already holds its own number is not flagged, but another lab's item holding it is", async () => {
  await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Reimport laptop", tracking: "individual", assetNumber: "RE-1" });
  const other = (await addLab(t, "Other Lab")).lab.id;
  const away = await mutate<{ item: { tag: string } }>(t.db, t.admin, "item.create", { labId: other, kind: "equipment", name: "Cross laptop", tracking: "individual", assetNumber: "CR-1" });
  const shown = await preview(await send([["Reimport laptop", "re-1", null, false], ["Cross laptop", "cr-1", null, false]]));
  const said = shown.problems.map((problem) => problem.message);
  expect(said.some((line) => line.includes("re-1"))).toBe(false);
  expect(said).toContain(`Asset number cr-1 is already used by ${away.item.tag} Cross laptop.`);
});

test("an asset number already used, or used twice in the workbook, makes the row a problem", async () => {
  const held = await mutate<{ item: { tag: string } }>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Holder", tracking: "individual", assetNumber: "TTC-ICT 001" });
  const fileId = await send([["Same number laptop", "ttc-ict001"], ["Twin one", "AB 12"], ["Twin two", "ab12"], ["Free laptop", "FREE-1"]]);
  const shown = await preview(fileId);
  const said = shown.problems.map((problem) => problem.message);
  expect(said).toContain(`Asset number ttc-ict001 is already used by ${held.item.tag} Holder.`);
  expect(said.filter((line) => line.includes("ab12"))).toHaveLength(1);
  expect(said.some((line) => line.includes("Free laptop") || line.includes("FREE-1"))).toBe(false);
  const done = await commit(fileId);
  expect(done.created).toBe(2); // Twin one and Free laptop
  expect(await itemRow("Same number laptop")).toBeUndefined();
  expect(await itemRow("Twin two")).toBeUndefined();
  expect(await itemRow("Twin one")).toMatchObject({ asset_number: "AB 12" });
  expect(await itemRow("Free laptop")).toMatchObject({ asset_number: "FREE-1" });
});

test("exports include asset number, brand and person in charge", async () => {
  const person = await addPerson("Export Owner");
  const exportLab = (await addLab(t, "Export Lab")).lab.id;
  const made = await mutate<{ item: { id: string; tag: string } }>(t.db, t.admin, "item.create", {
    labId: exportLab, kind: "equipment", name: "Export laptop", tracking: "individual", inLabSince: "2026-01-05", brand: "Dell", model: "OptiPlex", assetNumber: "EXP-77", personId: person.id,
  });
  const week = fridayOnOrAfter(todayIn());
  const inspectionId = (await mutate<{ inspection: { id: string } }>(t.db, t.admin, "inspection.open", { labId: exportLab, weekEnding: week })).inspection.id;
  await mutate(t.db, t.admin, "inspection.observe", { inspectionId, itemId: made.item.id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
  await mutate(t.db, t.admin, "inspection.declare", { inspectionId, noIncidents: true });
  const version = (await buildWeekReport(t.db, t.admin, exportLab, week)).inspection!.version;
  await mutate(t.db, t.admin, "inspection.submit", { inspectionId, expectedVersion: version });
  const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await reportToExcel(meta, report)) as unknown as ArrayBuffer);
  const table = (name: string) => {
    const values = book.getWorksheet(name)!.getSheetValues() as unknown[][];
    const headers = (values[1] ?? []).slice(1) as string[];
    return values.slice(2).filter(Boolean).map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index + 1]])));
  };
  const register = book.getWorksheet("Asset_Register")!;
  const headers = (register.getSheetValues()[1] as string[]).slice(1);
  const formatOf = (header: string) => register.getCell(2, headers.indexOf(header) + 1).numFmt;
  expect(formatOf("At this site since")).toBe("dd/mm/yyyy");
  expect(formatOf("Quantity")).not.toBe("dd/mm/yyyy");
  expect(table("Asset_Register").find((row) => row["Asset ID"] === made.item.tag)).toMatchObject({ "Asset number": "EXP-77", "Person in charge": "Export Owner", "Brand / model": "OptiPlex" });
  expect(table("Asset details").find((row) => row["Asset ID"] === made.item.tag)).toMatchObject({ Brand: "Dell", Model: "OptiPlex", "Asset number": "EXP-77", "Person in charge": "Export Owner" });
});
