import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fridayOnOrAfter as weekOf_, todayIn as today_ } from "@/lib/domain/weeks";
import { reportToExcel, reportToPdf, safeCell } from "@/lib/server/reports/export";
import { buildWeekReport, getRevision } from "@/lib/server/reports/reports";
import { addLab, formerStaff, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string } };
let t: TestDb;
let lab: string;
let inspectionId: string;
// The reporting week in progress today. (It was a fixed date once, and the tests stopped passing the day that week ended.)
const W = weekOf_(today_());

beforeAll(async () => {
  t = await openTestDb("lr3_export");
  lab = (await addLab(t, "Electronics")).lab.id;
  const tech = await formerStaff(t, "Export Tech");
  const group = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Workstation", tracking: "group", quantity: 25 });
  const risky = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "=HYPERLINK(\"http://x\",\"click\")", tracking: "individual" });
  inspectionId = (await mutate<{ inspection: { id: string } }>(t.db, tech, "inspection.open", { labId: lab, weekEnding: W })).inspection.id;
  await mutate(t.db, tech, "inspection.observe", {
    inspectionId, itemId: group.item.id,
    groups: [{ quantity: 19, presence: "present", condition: "working" }, { quantity: 5, presence: "present", condition: "not_working", note: "+cmd|' /C calc'!A0" }, { quantity: 1, presence: "present", condition: "needs_repair", note: "CMOS battery" }],
  });
  await mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: risky.item.id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
  await mutate(t.db, tech, "inspection.declare", { inspectionId, noIncidents: true });
  await mutate(t.db,tech,"inspection.notes",{inspectionId,expectedVersion:0,note:"Keyboard replacement on Friday"});
  const version = (await buildWeekReport(t.db, tech, lab, W)).inspection!.version;
  await mutate(t.db, tech, "inspection.submit", { inspectionId, expectedVersion: version });
});
afterAll(async () => t.close());

describe("scenario Y: exports come from the stored report and agree with it", () => {
  test("the Excel file carries the register and the week in the layout of the import workbook, and reads back as one", async () => {
    const { readWorkbook } = await import("@/lib/server/workbooks/workbook");
    const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
    const read = await readWorkbook(await reportToExcel(meta, report));
    expect(read.weeks.map((week) => [week.sheet, week.weekEnding, week.preparedBy])).toEqual([[`WEEK ${W}`, W, meta.submittedBy]]);
    expect(read.rooms).toEqual([report.lab.code]);
    // one register row per record, each with its asset ID
    expect(read.register.map((row) => row.assetId).sort()).toEqual(report.rows.map((row) => row.item.tag).sort());
    // every unit that was checked comes back with the condition it was given
    const checked = report.rows.flatMap((row) => row.current?.groups ?? []);
    expect(read.weeks[0]!.rows.reduce((sum, row) => sum + row.quantity, 0)).toBe(checked.reduce((sum, group) => sum + group.quantity, 0));
    expect(read.weeks[0]!.rows.every((row) => row.explicitId)).toBe(true);
  });
  test("the Excel file has the same totals as the report and treats typed text as text, never as a formula", async () => {
    const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await reportToExcel(meta, report)) as unknown as ArrayBuffer);
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(["Summary", "Asset_Register", `WEEK ${W}`, "Inspection results", "Asset details", "Issues", "Issue history", "Work orders", "Work order progress", "Activity", "Assessments", "Checklist"]);

    const summary = Object.fromEntries(book.getWorksheet("Summary")!.getSheetValues().slice(1).map((row) => [(row as unknown[])[1], (row as unknown[])[2]]));
    expect(summary["Availability (%)"]).toBe(report.availability.percent);
    expect(summary["Working and present (units)"]).toBe(20);
    expect(summary["Registered units"]).toBe(26);
    expect(summary["Report"]).toBe(meta.ref);
    expect(summary["Inspection notes"]).toBe("Keyboard replacement on Friday");

    const equipment = book.getWorksheet("Inspection results")!;
    const rows = equipment.getSheetValues().slice(2) as unknown[][];
    const units = rows.reduce((sum, row) => sum + Number(row[4]), 0);
    expect(units).toBe(report.progress.checkedUnits);
    expect(rows).toHaveLength(4);
    // nothing in the workbook is a formula, and risky text is stored with a leading apostrophe
    let formulas = 0;
    book.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell((cell) => void (cell.type === ExcelJS.ValueType.Formula && formulas++))));
    expect(formulas).toBe(0);
    const texts = rows.flatMap((row) => row.map(String));
    expect(texts.some((value) => value.startsWith("'=HYPERLINK"))).toBe(true);
    expect(texts.some((value) => value.startsWith("'+cmd"))).toBe(true);
    expect(equipment.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
  });

  test("the workbook suits any kind of asset: computer columns appear only when a computer was recorded", async () => {
    const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
    const headings = async (one: typeof report) => {
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await reportToExcel(meta, one)) as unknown as ArrayBuffer);
      return (book.getWorksheet("Asset_Register")!.getRow(1).values as string[]).slice(1);
    };
    const plain = await headings(report);
    expect(plain.slice(0, 3)).toEqual(["Site", "Item", "Asset ID"]);
    expect(plain.slice(-2)).toEqual(["Used for", "Notes"]);
    expect(plain).not.toContain("CPU");
    const details = { ...report.details!, items: report.details!.items.map((item, index) => (index ? item : { ...item, cpu: "Core i5" })) };
    expect(await headings({ ...report, details })).toEqual([...plain, "CPU", "RAM", "Storage", "Operating system", "IP address"]);
  });

  test("the PDF is produced for the same revision", async () => {
    const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
    const pdf = await reportToPdf(meta, report);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(2_000);
    expect((pdf.toString("latin1").match(/\/Type \/Page[^s]/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });

  test("500 findings fit: long tables continue on later pages", async () => {
    const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
    const big = { ...report, rows: Array.from({ length: 500 }, (_, index) => ({ ...report.rows[0]!, item: { ...report.rows[0]!.item, id: `x${index}`, tag: `L1-E-${index}`, name: `Workstation ${index} with a deliberately long descriptive name that has to wrap` } })) };
    const pdf = await reportToPdf(meta, big);
    const pages = (pdf.toString("latin1").match(/\/Type \/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThan(10);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await reportToExcel(meta, big)) as unknown as ArrayBuffer);
    expect(book.getWorksheet("Inspection results")!.rowCount).toBe(1 + 500 * 3);
  });

  test("safeCell leaves numbers and ordinary text alone", () => {
    expect(safeCell(12)).toBe(12);
    expect(safeCell("Projector")).toBe("Projector");
    expect(safeCell("-5 boxes")).toBe("'-5 boxes");
    expect(safeCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(safeCell(null)).toBe("");
  });
});