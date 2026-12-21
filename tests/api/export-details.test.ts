import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import type { Actor } from "@/lib/server/auth";
import type { CustomField } from "@/lib/server/assets/custom-fields";
import { reportToExcel } from "@/lib/server/reports/export";
import { listReference, type RefOption } from "@/lib/server/reference";
import { buildWeekReport, getRevision } from "@/lib/server/reports/reports";
import { addLab, formerStaff, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string } };
type Order = { workOrder: { id: string; ref: string; version: number } };
let t: TestDb;
let lab: string;
let tech: Actor;
let inspectionId: string;
let options: RefOption[];
let pc: One;
let issueRefs: string[];
let orderRef: string;
const W = fridayOnOrAfter(todayIn());
const opt = (key: string) => options.find((option) => option.seedKey === key)!.id;

/** A worksheet as header → value rows. */
const table = (book: ExcelJS.Workbook, name: string, headerRow = 1) => {
  const sheet = book.getWorksheet(name)!;
  const values = sheet.getSheetValues() as unknown[][];
  const headers = (values[headerRow] ?? []).slice(1) as string[];
  return values.slice(headerRow + 1).filter(Boolean).map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index + 1]])));
};
const excel = async (bytes: Buffer) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as ArrayBuffer);
  return book;
};

beforeAll(async () => {
  t = await openTestDb("lr3_export_details");
  lab = (await addLab(t, "Computing")).lab.id;
  // The week was recorded before the upgrade by a staff account: its name still shows in the export.
  tech = await formerStaff(t, "Detail Tech");
  options = await listReference(t.db, t.admin, {});
  const desktop = options.find((option) => option.field === "product_type" && option.label === "Desktop computer")!.id;
  const field = (payload: Record<string, unknown>) => mutate<{ field: CustomField }>(t.db, t.admin, "customField.create", { scopeId: desktop, ...payload });
  const warranty = (await field({ label: "Warranty ends", kind: "date" })).field.id;
  const touch = (await field({ label: "Touch screen", kind: "yes_no" })).field.id;

  pc = await mutate<One>(t.db, t.admin, "item.create", {
    labId: lab, kind: "equipment", name: "Lab PC", tracking: "individual", productTypeId: desktop, model: "Dell OptiPlex 7010", serial: "SN-7010-42",
    specs: { cpu: "Core i5-13500", ram: "16 GB", storage: "512 GB SSD", os: "Windows 11", gpu: "Intel UHD 770" }, ipAddress: "10.0.0.42", teachingUse: "Programming",
    notes: "Bench 3", custom: { [warranty]: "2027-06-30", [touch]: "yes" },
  });
  const chairs = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Chair", tracking: "group", quantity: 4 });

  // Two issues on the PC, and one work order that moves through three steps.
  const raise = (summary: string) =>
    mutate<{ issue: { id: string; ref: string } }>(t.db, tech, "issue.create", { itemId: pc.item.id, summary, issueTypeIds: [opt("issue_types.power_issue")], affectedQuantity: 1, firstIdentified: null });
  const first = await raise("Does not power on");
  const second = await raise("Fan is loud");
  issueRefs = [first.issue.ref, second.issue.ref];
  let order = await mutate<Order>(t.db, tech, "workorder.create", {
    itemId: pc.item.id, issueId: first.issue.id, title: "Replace power supply", description: "Fit a 300 W unit", actionIds: [opt("required_actions.needs_repair")], priorityId: opt("priority.high"),
  });
  orderRef = order.workOrder.ref;
  const move = async (to: string, note?: string) => (order = await mutate<Order>(t.db, tech, "workorder.transition", { id: order.workOrder.id, expectedVersion: order.workOrder.version, to, note }));
  await move("work_status.in_progress");
  await move("work_status.waiting_for_parts", "Power supply on order, PO 5521");

  inspectionId = (await mutate<{ inspection: { id: string } }>(t.db, tech, "inspection.open", { labId: lab, weekEnding: W })).inspection.id;
  await mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "No power" }] });
  await mutate(t.db, tech, "inspection.observe", { inspectionId, itemId: chairs.item.id, groups: [{ quantity: 4, presence: "present", condition: "working" }] });
  const version = (await buildWeekReport(t.db, tech, lab, W)).inspection!.version;
  await mutate(t.db, tech, "inspection.submit", { inspectionId, expectedVersion: version });
});
afterAll(async () => t.close());

test("a submitted report keeps the item details, every issue and work order, and the work's progress", async () => {
  const { report } = await getRevision(t.db, t.admin, inspectionId);
  expect(report.details).toBeDefined();
  expect(report.details!.items.find((item) => item.itemId === pc.item.id)).toMatchObject({
    productType: "Desktop computer", serial: "SN-7010-42", cpu: "Core i5-13500", gpu: "Intel UHD 770", ipAddress: "10.0.0.42", notes: "Bench 3",
  });
  expect(report.details!.issues.map((issue) => issue.ref).sort()).toEqual([...issueRefs].sort());
  const order = report.details!.workOrders.find((entry) => entry.ref === orderRef)!;
  expect(order).toMatchObject({ description: "Fit a 300 W unit", issue: issueRefs[0], status: "Waiting for Parts", openAtEnd: true, holdReason: "Power supply on order, PO 5521", createdBy: "Detail Tech" });
  expect(order.history.map((step) => step.to)).toEqual(["Pending", "In Progress", "Waiting for Parts"]);
  expect(order.history.every((step) => step.inWeek)).toBe(true);
});

test("the Excel file shows those details on their own sheets and fills the register's columns", async () => {
  const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
  const book = await excel(await reportToExcel(meta, report));

  const register = table(book, "Asset_Register").find((row) => row["Asset ID"] === pc.item.tag)!;
  expect(register).toMatchObject({ "Product type": "Desktop computer", "Serial number": "SN-7010-42", CPU: "Core i5-13500", RAM: "16 GB", "Operating system": "Windows 11", "IP address": "10.0.0.42", "Used for": "Programming", Notes: "Bench 3" });

  const asset = table(book, "Asset details").find((row) => row["Asset ID"] === pc.item.tag)!;
  expect(asset).toMatchObject({ Graphics: "Intel UHD 770", "Warranty ends": "30-Jun-2027", "Touch screen": "Yes", Status: "In use" });

  const issues = table(book, "Issues");
  expect(issues.map((row) => row.Issue).sort()).toEqual([...issueRefs].sort());
  expect(issues.find((row) => row.Issue === issueRefs[0])).toMatchObject({ "Reported by": "Detail Tech", "Work orders": orderRef, "At the end of the week": "Open" });
  expect(table(book, "Issue history").filter((row) => row["What happened"] === "Reported")).toHaveLength(2);

  expect(table(book, "Work orders").find((row) => row["Work order"] === orderRef)).toMatchObject({ Description: "Fit a 300 W unit", Issue: issueRefs[0], "Actions needed": "Needs Repair", "Still open at the end of the week": "Yes" });
  const progress = table(book, "Work order progress").filter((row) => row["Work order"] === orderRef);
  expect(progress.map((row) => [row.From, row.To])).toEqual([["Created", "Pending"], ["Pending", "In Progress"], ["In Progress", "Waiting for Parts"]]);
  expect(progress[2]!.Note).toBe("Power supply on order, PO 5521");

  // The weekly tab holds one issue in its columns; the second is named in the remarks, so nothing is dropped.
  const week = table(book, `WEEK ${W}`, 4).find((row) => row["Asset ID"] === pc.item.tag)!;
  expect(String(week.Remarks)).toContain(`Also open: ${issueRefs[1]} Fan is loud`);
});

test("the export still reads back as an import workbook", async () => {
  const { readWorkbook } = await import("@/lib/server/workbooks/workbook");
  const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
  const read = await readWorkbook(await reportToExcel(meta, report));
  const row = read.register.find((entry) => entry.assetId === pc.item.tag)!;
  expect(row.serial).toBe("SN-7010-42");
  expect(row.specs).toMatchObject({ cpu: "Core i5-13500", ram: "16 GB" });
});

test("a report submitted before details were kept says so instead of filling them from today's records", async () => {
  const { meta, report } = await getRevision(t.db, t.admin, inspectionId);
  const { details: _details, ...older } = report;
  const book = await excel(await reportToExcel(meta, older));
  for (const name of ["Asset details", "Issue history", "Work order progress"]) {
    expect(book.getWorksheet(name)!.getCell("A1").value).toBe("Not recorded in this report");
  }
  const register = table(book, "Asset_Register").find((row) => row["Asset ID"] === pc.item.tag)!;
  expect(register["Serial number"] ?? "").toBe("");
  const summary = Object.fromEntries(book.getWorksheet("Summary")!.getSheetValues().slice(1).map((row) => [(row as unknown[])[1], (row as unknown[])[2]]));
  expect(String(summary["Item details, issue and work order history"])).toContain("submitted before");
});
