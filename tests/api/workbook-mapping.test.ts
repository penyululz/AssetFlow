/**
 * Importing a workbook made to match AssetFlow: asset IDs that identify records (given, or issued
 * automatically, and changeable afterwards), and the fault and action columns raised as issues and work
 * orders, once.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { storeFile } from "@/lib/server/files";
import { getWeek } from "@/lib/server/inspections/inspections";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import { assetIdOf, readWorkbook } from "@/lib/server/workbooks/workbook";
import type { ImportResult, WorkbookPreview } from "@/lib/server/workbooks/workbook-import";
import { addLab, formerStaff, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let lab: string;
let other: string;
let faris: Actor;
let dir: string;

const day = (date: string) => new Date(`${date}T00:00:00Z`);
const REGISTER = ["Lab", "Item", "Asset ID", "Kind", "Product type", "Brand / model", "Serial number", "Quantity", "Location", "In lab since", "Active", "CPU", "RAM", "IP address", "Notes"];
const WEEK = ["Lab", "Item", "Asset ID", "Quantity", "Availability", "Condition", "Date checked", "Issue type", "Action needed", "Priority", "Owner", "Due date", "Status", "Remarks"];
type Check = [item: string, assetId: string | null, quantity: number, condition: string, issue?: string | null, action?: string | null, priority?: string | null, owner?: string | null, due?: string | null, status?: string | null, remarks?: string | null];

async function workbook(register: (string | number | Date | null)[][], weeks: { ending: string; rows: Check[] }[]) {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("How to use").addRow(["AssetFlow workbook"]);
  const assets = book.addWorksheet("Asset_Register");
  assets.getRow(1).values = REGISTER;
  register.forEach((row, index) => (assets.getRow(2 + index).values = row as never));
  for (const week of weeks) {
    const sheet = book.addWorksheet(`WEEK ${week.ending}`);
    sheet.getRow(1).values = ["Week ending", day(week.ending)];
    sheet.getRow(2).values = ["Prepared by", "Faris"];
    sheet.getRow(4).values = WEEK;
    week.rows.forEach(([item, assetId, quantity, condition, issue, action, priority, owner, due, status, remarks], index) => {
      sheet.getRow(5 + index).values = ["C7-3-C", item, assetId, quantity, "Available", condition, day(week.ending), issue ?? null, action ?? null, priority ?? null, owner ?? null, due ? day(due) : null, status ?? null, remarks ?? null] as never;
    });
  }
  const lists = book.addWorksheet("Lists"); // the choices behind the drop-downs: not a weekly tab
  lists.getRow(1).values = ["Condition", "Issue type"];
  lists.getRow(2).values = ["Working", "Power Issue"];
  book.addWorksheet("Template").getRow(4).values = WEEK;
  return Buffer.from(await book.xlsx.writeBuffer());
}

const since = day("2026-09-01");
const ASSETS = [
  ["C7-3-C", "Old laptop", "TTCMTNG0011", "Equipment", "Laptop", "Acer Aspire", "SN-11", 1, "Cabinet 2", since, "Yes", "Core i3", "4 GB", "192.168.1.50", "Teaching unit"],
  ["C7-3-C", "Old laptop", "TTCMTNG0012", "Equipment", "Laptop", "Acer Aspire", "SN-12", 1, "Cabinet 2", since, "Yes", null, null, null, null],
  ["C7-3-C", "Multimeter", null, "Tool", "Multimeter", null, null, 5, null, since, "Yes", null, null, null, null],
  ["C7-3-C", "VGA-only monitor", null, "Equipment", "Monitor", null, null, 10, null, since, "Yes", null, null, null, null],
  ["C7-3-C", "Mystery device", null, "Equipment", "Not a real type", null, null, 1, null, since, "Yes", null, null, null, null],
  ["C7-3-C", "Borrowed switch", "TAKEN-01", "Equipment", "Network switch", null, null, 1, null, since, "Yes", null, null, null, null],
];
const FIRST: Check[] = [
  ["Old laptop", "TTCMTNG0011", 1, "Working"],
  ["Old laptop", "TTCMTNG0012", 1, "Incomplete", "Battery Issue", "Missing Parts", "High", "Faris", "2026-10-30", "Waiting purchase", "Battery will not hold charge"],
  ["Old laptop", null, 1, "Working"], // listed one by one in the register: this row does not say which
  ["Multimeter", null, 3, "Working"],
  ["Multimeter", null, 2, "Incomplete", "Battery depleted / missing", "Purchase required", null, "Procurement", null, "Waiting purchase", "date requested 28/8/2026"],
  ["VGA-only monitor", null, 6, "Not working", "No power", "Technical inspection"],
  ["VGA-only monitor", null, 2, "Not working", "No power", "Technical inspection", null, null, null, null, "second bench"],
  ["VGA-only monitor", null, 1, "Not tested", "Requires functional test", "Test with a working cable"],
  ["VGA-only monitor", null, 1, "Needs repair", "Strange smell", null],
  ["Mystery device", null, 1, "Working", "Screen damage", "Repair", null, null, null, "Resolved"],
  ["Laptop Acer", "TTCMTNG0013", 1, "Working"], // not in the register at all
  ["Borrowed switch", "TAKEN-01", 1, "Working"],
];
const SECOND: Check[] = [
  ["Old laptop", "TTCMTNG0012", 1, "Incomplete", "Battery Issue", "Missing Parts", "High", "Faris"],
  ["VGA-only monitor", null, 8, "Not working", "No power", "Technical inspection"],
  ["VGA-only monitor", null, 2, "Working"],
];

const startJob = (kind: string, payload: unknown) => mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind, payload });
async function runJob<R>(kind: string, payload: unknown): Promise<R> {
  const { job } = await startJob(kind, payload);
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  expect(done.error ?? null).toBeNull();
  return done.result as R;
}
const send = async (name: string, bytes: Buffer) => (await storeFile(t.db, t.admin, { name, bytes, purpose: "import" })).id;
const one = async <T>(text: string, values: unknown[] = []) => (await t.owner.query(text, values)).rows as T[];
const itemsNamed = (name: string) =>
  one<{ id: string; tag: string; tracking: string; quantity: number; kind: string; serial: string | null; location: string | null; ip_address: string | null; specs: Record<string, string> | null; type: string | null; notes: string; version: number }>(
    `select i.id, i.tag, i.tracking, i.quantity, i.kind, i.serial, i.location, i.ip_address, i.specs, p.label as type, i.notes, i.version
     from items i join item_names n on n.id = i.name_id left join ref_options p on p.id = i.product_type_id where n.name = $1 and i.lab_id = $2 order by i.tag`,
    [name, lab],
  );
const issuesOf = (itemId: string) =>
  one<{ id: string; summary: string; affected: number; first: string; status: string; types: string }>(
    `select s.id, s.summary, s.affected_quantity as affected, to_char(s.first_identified, 'YYYY-MM-DD') as first, s.status,
       (select string_agg(o.label, ', ' order by o.label) from issue_type_links l join ref_options o on o.id = l.option_id where l.issue_id = s.id) as types
     from issues s where s.item_id = $1 order by s.number`,
    [itemId],
  );
const workOf = (itemId: string) =>
  one<{ title: string; description: string | null; priority: string; status: string; owner: string | null; due: string | null; issue_id: string | null; actions: string | null }>(
    `select w.title, w.description, p.label as priority, s.label as status, u.name as owner, to_char(w.due_date, 'YYYY-MM-DD') as due, w.issue_id,
       (select string_agg(o.label, ', ' order by o.label) from work_order_actions a join ref_options o on o.id = a.option_id where a.work_order_id = w.id) as actions
     from work_orders w join ref_options p on p.id = w.priority_id join ref_options s on s.id = w.status_id left join users u on u.id = w.owner_id where w.item_id = $1 order by w.number`,
    [itemId],
  );

let fileId: string;
let result: ImportResult;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_mapping");
  lab = (await addLab(t, "Networking Lab")).lab.id;
  await t.owner.query("update labs set code = 'C7-3-C' where id = $1", [lab]);
  other = (await addLab(t, "Other Lab")).lab.id;
  // the workbook names its owner, and a staff account kept from before the upgrade has that very name:
  // the import still gives the work to nobody and tells nobody
  faris = await formerStaff(t, "Faris");
  // An asset ID that already belongs to something else, in another lab.
  await mutate(t.db, t.admin, "item.create", { labId: other, kind: "equipment", name: "Someone else's switch", tracking: "individual", tag: "TAKEN-01" });
  fileId = await send("C7-3-C.xlsx", await workbook(ASSETS, [{ ending: "2026-09-25", rows: FIRST }, { ending: "2026-10-02", rows: SECOND }]));
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("an asset ID is one label with a digit in it; several, or a description, are words", () => {
  expect(["TTCMTNG0013", "NET-EQ-0004", "PC/12", "a1b"].map(assetIdOf)).toEqual(["TTCMTNG0013", "NET-EQ-0004", "PC/12", "a1b"]);
  expect(["Office desktop No. 60", "TTC001, TTC002", "spare", "A1", "", null].map(assetIdOf)).toEqual([null, null, null, null, null, null]);
});

test("the workbook AssetFlow makes is read by its own headings, and its Lists and Template tabs are not weeks", async () => {
  const book = await readWorkbook(await workbook(ASSETS, [{ ending: "2026-09-25", rows: FIRST }]));
  expect(book.problems).toEqual([]);
  expect(book.weeks.map((week) => [week.sheet, week.weekEnding, week.preparedBy, week.rows.length])).toEqual([["WEEK 2026-09-25", "2026-09-25", "Faris", FIRST.length]]);
  expect(book.register[0]).toMatchObject({ room: "C7-3-C", item: "Old laptop", assetId: "TTCMTNG0011", kind: "equipment", type: "Laptop", model: "Acer Aspire", serial: "SN-11", baseline: 1, location: "Cabinet 2", since: "2026-09-01", ipAddress: "192.168.1.50", specs: { cpu: "Core i3", ram: "4 GB" }, notes: "Teaching unit" });
  expect(book.register[2]).toMatchObject({ item: "Multimeter", assetId: null, kind: "tool", baseline: 5 });
  expect(book.weeks[0]!.rows[1]).toMatchObject({ assetId: "TTCMTNG0012", fault: "Battery Issue", action: "Missing Parts", priority: "High", owner: "Faris", targetDate: "2026-10-30", status: "Waiting purchase", remarks: "Battery will not hold charge" });
  expect(book.weeks[0]!.rows[0]).toMatchObject({ fault: null, action: null, status: null });
});

test("before anything is saved, the preview says what each fault and action will be recorded as", async () => {
  const preview = await runJob<WorkbookPreview>("workbook.read", { fileId });
  expect(preview.items.filter((item) => item.item === "Old laptop").map((item) => [item.tag, item.quantity])).toEqual([["TTCMTNG0011", 1], ["TTCMTNG0012", 1]]);
  expect(preview.items.find((item) => item.item === "Laptop Acer")).toMatchObject({ tag: "TTCMTNG0013", quantity: 1, inRegister: false });
  expect(preview.items.find((item) => item.item === "Multimeter")).toMatchObject({ tag: "", quantity: 5 });
  const first = preview.work.filter((entry) => entry.sheet === "WEEK 2026-09-25");
  expect(first.map((entry) => [entry.item, entry.quantity, entry.issueType, entry.actionChoice, entry.owner, entry.resolved])).toEqual([
    ["Old laptop", 1, "Battery Issue", "Missing Parts", "Faris", false],
    ["Multimeter", 2, "Battery Issue", "Missing Parts", "Procurement", false],
    ["VGA-only monitor", 6, "Power Issue", "Needs Inspection", null, false],
    ["VGA-only monitor", 2, "Power Issue", "Needs Inspection", null, false],
    ["VGA-only monitor", 1, null, "Needs Testing", null, false], // asks for a test: not a problem with the item
    ["VGA-only monitor", 1, "Unknown Issue", null, null, false], // words that match nothing are not guessed at
    ["Mystery device", 1, "Physical Damage", "Needs Repair", null, true], // the workbook says it is dealt with
  ]);
  expect(first[5]).toMatchObject({ fault: "Strange smell", unknownFault: true });
  expect(preview.problems.map((problem) => problem.message)).toContainEqual(expect.stringContaining("Old laptop: the register lists these one by one"));
});

test("records are found or made by asset ID, and given the next ID when the workbook has none", async () => {
  result = await runJob<ImportResult>("workbook.import", { fileId, rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-09-25": "2026-09-25", "WEEK 2026-10-02": "2026-10-02" } });
  const laptops = await itemsNamed("Old laptop");
  expect(laptops.map((item) => [item.tag, item.tracking, item.quantity, item.type, item.serial, item.location])).toEqual([
    ["TTCMTNG0011", "individual", 1, "Laptop", "SN-11", "Cabinet 2"],
    ["TTCMTNG0012", "individual", 1, "Laptop", "SN-12", "Cabinet 2"],
  ]);
  expect(laptops[0]).toMatchObject({ ip_address: "192.168.1.50", specs: { cpu: "Core i3", ram: "4 GB" } });
  expect(laptops[0]!.notes).toContain("Teaching unit");
  // no asset ID in the workbook: the lab's next one, in the lab's own pattern
  const [meters] = await itemsNamed("Multimeter");
  expect(meters).toMatchObject({ tracking: "group", quantity: 5, kind: "tool", type: "Multimeter" });
  expect(meters!.tag).toMatch(/^C7-3-C-/);
  // a product type that is not on the list is not invented: it is kept in the notes
  const [mystery] = await itemsNamed("Mystery device");
  expect(mystery!.type).toBeNull();
  expect(mystery!.notes).toContain("Equipment type in the workbook: Not a real type.");
  // something only the weekly tab lists, always with the same single ID: that ID is its own
  expect((await itemsNamed("Laptop Acer")).map((item) => [item.tag, item.tracking])).toEqual([["TTCMTNG0013", "individual"]]);
  // an ID that belongs to something else is never reused or worked around
  expect(await itemsNamed("Borrowed switch")).toEqual([]);
  expect(result.skipped.find((entry) => entry.item === "Borrowed switch (TAKEN-01)" && entry.sheet === null)?.reason).toBe("Asset ID TAKEN-01 already belongs to Someone else's switch in Other Lab. No record was made.");
  expect(result.created).toBe(6);
});

test("each weekly row is recorded against the record its asset ID names", async () => {
  const week = await getWeek(t.db, t.admin, lab, "2026-09-25");
  const row = (tag: string) => week.rows.find((entry) => entry.item.tag === tag)!;
  expect(row("TTCMTNG0011").current!.groups.map((group) => group.condition)).toEqual(["working"]);
  expect(row("TTCMTNG0012").current!.groups.map((group) => group.condition)).toEqual(["incomplete"]);
  expect(row("TTCMTNG0013").current!.groups.map((group) => group.condition)).toEqual(["working"]);
  // the row that did not say which laptop it meant went nowhere, and is said
  expect(result.skipped.map((entry) => `${entry.item}: ${entry.reason}`)).toContainEqual("Old laptop: Row 7: the register lists these one by one, each with its asset ID, and this row does not give one of them.");
});

test("faults become issues and actions become work orders, with their type, priority and date; the owner is kept in words only", async () => {
  const [, second] = await itemsNamed("Old laptop");
  const laptopIssues = await issuesOf(second!.id);
  expect(laptopIssues).toHaveLength(1); // both weeks mention it: one problem, with its first date
  expect(laptopIssues[0]).toMatchObject({ types: "Battery Issue", affected: 1, first: "2026-09-25", status: "open" });
  expect(laptopIssues[0]!.summary).toContain("Battery Issue: Battery will not hold charge");
  expect(laptopIssues[0]!.summary).toContain('From "C7-3-C.xlsx", tab WEEK 2026-09-25, row 6.');
  const laptopWork = await workOf(second!.id);
  expect(laptopWork).toHaveLength(1);
  expect(laptopWork[0]).toMatchObject({ title: "Missing Parts", actions: "Missing Parts", priority: "High", status: "Pending", owner: null, due: "2026-10-30", issue_id: laptopIssues[0]!.id });
  expect(laptopWork[0]!.description).toContain("Owner in the workbook: Faris.");
  // nothing new is written to the "assign to" column, and nobody, Faris included, is told about it
  expect((await one<{ n: number }>("select count(*)::int as n from work_orders where owner_id is not null"))[0]!.n).toBe(0);
  expect((await one<{ n: number }>("select count(*)::int as n from notifications"))[0]!.n).toBe(0);
  expect(laptopWork[0]!.description).toContain("Status in the workbook: Waiting purchase.");

  // the older workbooks' own phrases, and an owner who is not a person in the system
  const [meters] = await itemsNamed("Multimeter");
  expect(await issuesOf(meters!.id)).toMatchObject([{ types: "Battery Issue", affected: 2 }]);
  const meterWork = await workOf(meters!.id);
  expect(meterWork).toMatchObject([{ title: "Purchase required", actions: "Missing Parts", priority: "Medium", owner: null }]);
  expect(meterWork[0]!.description).toContain("Owner in the workbook: Procurement.");

  // two rows with the same fault and the same action are one problem covering both; the later week adds nothing
  const [monitors] = await itemsNamed("VGA-only monitor");
  const monitorIssues = await issuesOf(monitors!.id);
  expect(monitorIssues.map((issue) => [issue.types, issue.affected, issue.first])).toEqual([["Power Issue", 8, "2026-09-25"], ["Unknown Issue", 1, "2026-09-25"]]);
  expect(monitorIssues[1]!.summary).toContain("Strange smell"); // the workbook's words are kept where no type matched
  const monitorWork = await workOf(monitors!.id);
  expect(monitorWork.map((order) => [order.title, order.actions, order.issue_id === monitorIssues[0]!.id])).toEqual([
    ["Technical inspection", "Needs Inspection", true],
    ["Test with a working cable", "Needs Testing", false], // a test to be done, with no problem recorded against the item
  ]);
  // what the workbook marks as resolved raises nothing
  const [mystery] = await itemsNamed("Mystery device");
  expect(await issuesOf(mystery!.id)).toEqual([]);
  expect(await workOf(mystery!.id)).toEqual([]);
  expect(result).toMatchObject({ issuesRaised: 4, workRaised: 4 });
});

test("importing the same workbook again raises nothing twice and makes nothing twice", async () => {
  const count = async () => (await one<{ items: number; issues: number; work: number }>("select (select count(*) from items)::int as items, (select count(*) from issues)::int as issues, (select count(*) from work_orders)::int as work"))[0];
  const before = await count();
  const again = await runJob<ImportResult>("workbook.import", { fileId, rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-09-25": "2026-09-25", "WEEK 2026-10-02": "2026-10-02" } });
  expect(await count()).toEqual(before);
  expect(again).toMatchObject({ created: 0, issuesRaised: 0, workRaised: 0 });
  expect(again.alreadyOpen).toBeGreaterThan(0);
});

test("problems and work are raised only when asked for", async () => {
  const quiet = (await addLab(t, "Quiet Lab")).lab.id;
  const file = await send("quiet.xlsx", await workbook([["C7-3-C", "Quiet monitor", null, "Equipment", "Monitor", null, null, 2, null, since, "Yes", null, null, null, null]], [{ ending: "2026-09-25", rows: [["Quiet monitor", null, 2, "Not working", "No power", "Technical inspection"]] }]));
  const done = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": quiet }, weeks: { "WEEK 2026-09-25": "2026-09-25" }, raise: false });
  expect(done).toMatchObject({ created: 1, recorded: 1, issuesRaised: 0, workRaised: 0 });
  const [made] = await one<{ id: string }>("select i.id from items i join item_names n on n.id = i.name_id where n.name = 'Quiet monitor'");
  expect(await issuesOf(made!.id)).toEqual([]);
  expect(await workOf(made!.id)).toEqual([]);
});

test("an asset ID, given or automatic, can be changed afterwards, and the old one is never handed to another record", async () => {
  const [meters] = await itemsNamed("Multimeter");
  const automatic = meters!.tag;
  await mutate(t.db, t.admin, "item.update", { id: meters!.id, expectedVersion: meters!.version, name: "Multimeter", tag: "TTCMTNG0020" });
  expect((await itemsNamed("Multimeter"))[0]!.tag).toBe("TTCMTNG0020");
  await expect(mutate(t.db, t.admin, "item.create", { labId: lab, kind: "tool", name: "Another meter", tracking: "individual", tag: automatic })).rejects.toMatchObject({ code: "DUPLICATE_TAG" });
  // a later workbook that gives the new ID finds the same record
  const file = await send("later.xlsx", await workbook([["C7-3-C", "Multimeter", "TTCMTNG0020", "Tool", "Multimeter", null, null, 5, null, since, "Yes", null, null, null, null]], []));
  const later = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": lab }, weeks: {} });
  expect(later).toMatchObject({ created: 0, existing: 1 });
  expect(faris.id).toBeTruthy();
  expect((await one<{ n: number }>("select count(*)::int as n from notifications where user_id = $1", [faris.id]))[0]!.n).toBe(0);
});

test("the workbook the system makes for a lab lists what the lab has, and comes back as results on those same records", async () => {
  const { templateFor } = await import("@/lib/server/workbooks/workbook-template");
  const { bytes, name } = await templateFor(t.db, t.admin, { labId: lab, week: "2026-10-09" });
  expect(name).toBe("C7-3-C-week-2026-10-09.xlsx");
  const blank = await readWorkbook(bytes);
  const held = await one<{ name: string; tag: string; quantity: number }>("select n.name, i.tag, i.quantity from items i join item_names n on n.id = i.name_id where i.lab_id = $1 and i.archived_at is null order by n.name, i.tag", [lab]);
  expect(blank.register.map((row) => [row.item, row.assetId, row.baseline])).toEqual(held.map((item) => [item.name, item.tag, item.quantity]));
  expect(blank.rooms).toEqual(["C7-3-C"]);
  // every asset is listed for the week with no condition yet: none of them is taken to be working
  expect(blank.weeks).toHaveLength(1);
  expect(blank.weeks[0]).toMatchObject({ sheet: "WEEK 2026-10-09", weekEnding: "2026-10-09", skipped: held.length });
  expect(blank.weeks[0]!.rows).toEqual([]);
  // its lists are the system's own
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const lists = book.getWorksheet("Lists")!;
  const column = (title: string) => {
    const index = (lists.getRow(1).values as string[]).indexOf(title);
    return lists.getColumn(index).values.slice(2).filter(Boolean);
  };
  expect(column("Issue type")).toEqual((await one<{ label: string }>("select label from ref_options where field = 'issue_types' and archived_at is null order by sort_order, label")).map((row) => row.label));
  expect(column("Owner")).toEqual([]); // free text: an owner is not chosen from a list of people
  expect(column("Site")).toEqual(["C7-3-C"]);
  // filled in and imported: nothing new is made, and each result lands on the record with that asset ID
  const week = book.getWorksheet("WEEK 2026-10-09")!;
  for (let row = 5; row < 5 + held.length; row++) {
    week.getCell(row, 6).value = "Working";
    week.getCell(row, 7).value = day("2026-10-08");
  }
  const file = await send("filled.xlsx", Buffer.from(await book.xlsx.writeBuffer()));
  const before = (await one<{ n: number }>("select count(*)::int as n from items"))[0]!.n;
  const done = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-10-09": "2026-10-09" } });
  expect((await one<{ n: number }>("select count(*)::int as n from items"))[0]!.n).toBe(before);
  expect(done).toMatchObject({ created: 0, existing: held.length, recorded: held.length, skipped: [], issuesRaised: 0 });
  // a blank one offers every lab the person may see, and lists nothing
  const empty = await readWorkbook((await templateFor(t.db, t.admin, { labId: null, week: "2026-10-09" })).bytes);
  expect(empty.register).toEqual([]);
  await expect(templateFor(t.db, t.admin, { labId: null, week: "2026-10-08" })).rejects.toMatchObject({ code: "VALIDATION" });
});
// ---- audit of 96dfd7a ---------------------------------------------------------------------------------------

const plain = (item: string, assetId: string | null, quantity = 1) => ["C7-3-C", item, assetId, "Equipment", null, null, null, quantity, null, since, "Yes", null, null, null, null];
const freshLab = async (name: string) => (await addLab(t, name)).lab.id;
const tagsIn = async (labId: string) => (await one<{ name: string; tag: string; quantity: number }>("select n.name, i.tag, i.quantity from items i join item_names n on n.id = i.name_id where i.lab_id = $1 order by i.tag", [labId])).map((row) => [row.name, row.tag, row.quantity]);
async function failed(kind: string, payload: unknown) {
  const { job } = await startJob(kind, payload);
  await kick(t.db);
  return getJob(t.db, t.admin, job.id);
}

test("96-B01: any asset ID the application allows survives the workbook, short, wordy or spaced", async () => {
  const here = await freshLab("B01 Lab");
  const file = await send("b01.xlsx", await workbook([plain("Desk PC", "A1"), plain("Desk PC", "SPARE"), plain("Desk PC", "Office PC"), plain("Desk PC", "  Büro   7 ")], [{ ending: "2026-09-25", rows: [["Desk PC", "SPARE", 1, "Working"], ["Desk PC", "Office PC", 1, "Not working"]] }]));
  const done = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": here }, weeks: { "WEEK 2026-09-25": "2026-09-25" } });
  expect(done).toMatchObject({ created: 4, recorded: 2, skipped: [] });
  expect(await tagsIn(here)).toEqual([["Desk PC", "A1", 1], ["Desk PC", "Büro 7", 1], ["Desk PC", "Office PC", 1], ["Desk PC", "SPARE", 1]]); // four assets, not one group of four
  const week = await getWeek(t.db, t.admin, here, "2026-09-25");
  expect(week.rows.find((row) => row.item.tag === "Office PC")!.current!.groups[0]!.condition).toBe("not_working");
  // and the workbook the system makes for them comes back as the same four
  const { templateFor } = await import("@/lib/server/workbooks/workbook-template");
  await t.owner.query("update labs set code = 'C7-3-C-B01' where id = $1", [here]);
  const again = await readWorkbook((await templateFor(t.db, t.admin, { labId: here, week: "2026-10-09" })).bytes);
  expect(again.register.map((row) => [row.assetId, row.explicitId]).sort()).toEqual([["A1", true], ["Büro 7", true], ["Office PC", true], ["SPARE", true]]);
  // one that is too long is said, not dropped to "no ID"
  const long = await readWorkbook(await workbook([plain("Desk PC", "X".repeat(41))], []));
  expect(long.register).toEqual([]);
  expect(long.problems.map((problem) => problem.message)).toContainEqual("Desk PC: the asset ID is longer than 40 characters, so the row is left out. Shorten it.");
});

test("96-B02: a weekly row's asset ID is never set aside to match by name", async () => {
  const here = await freshLab("B02 Lab");
  // the register holds monitors as a quantity; the weekly row names one that the register does not list
  const file = await send("b02.xlsx", await workbook([plain("Monitor", null, 3)], [{ ending: "2026-09-25", rows: [["Monitor", "MON-002", 1, "Not working", "No power", "Technical inspection"], ["Monitor", null, 2, "Working"]] }]));
  const preview = await runJob<WorkbookPreview>("workbook.read", { fileId: file });
  expect(preview.problems.map((problem) => problem.message)).toContainEqual("Monitor: it gives asset ID MON-002, which the register does not list for this item. The row is not matched by name instead: correct the ID, or add that asset to the register. It is left out.");
  const done = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": here }, weeks: { "WEEK 2026-09-25": "2026-09-25" } });
  expect(done).toMatchObject({ created: 1, recorded: 1, issuesRaised: 0, workRaised: 0 }); // the fault was not raised against the other monitors
  expect(done.skipped.map((entry) => entry.reason)).toEqual(["Row 5: it gives asset ID MON-002, which the register does not list for this item. The row is not matched by name instead: correct the ID, or add that asset to the register."]);
  const week = await getWeek(t.db, t.admin, here, "2026-09-25");
  expect(week.rows[0]!.current!.groups.map((group) => [group.quantity, group.condition])).toEqual([[2, "working"]]);
  // with no register at all, each ID is its own record: two PCs, not a group of two
  const there = await freshLab("B02 Other");
  const loose = await send("b02-loose.xlsx", await workbook([], [{ ending: "2026-09-25", rows: [["Bench PC", "PC-001", 1, "Working"], ["Bench PC", "PC-002", 1, "Working"]] }]));
  expect(await runJob<ImportResult>("workbook.import", { fileId: loose, rooms: { "C7-3-C": there }, weeks: { "WEEK 2026-09-25": "2026-09-25" } })).toMatchObject({ created: 2, recorded: 2, skipped: [] });
  expect(await tagsIn(there)).toEqual([["Bench PC", "PC-001", 1], ["Bench PC", "PC-002", 1]]);
});

test("96-B03: the same asset ID on two register rows is refused, never added up", async () => {
  const here = await freshLab("B03 Lab");
  for (const second of [plain("Desk PC", "PC-001"), plain("Desk PC", "pc-001", 4), plain("Something else", "PC-001")]) {
    const file = await send("b03.xlsx", await workbook([plain("Desk PC", "PC-001"), second], []));
    const read = await failed("workbook.read", { fileId: file });
    expect(read.status).toBe("failed");
    expect(read.error).toContain("is on register rows 2 and 3. One ID is one asset");
    const imported = await failed("workbook.import", { fileId: file, rooms: { "C7-3-C": here }, weeks: {} });
    expect(imported.status).toBe("failed");
  }
  expect(await tagsIn(here)).toEqual([]);
});

test("96-B05: the same action under two different problems is two work orders, each linked to its own", async () => {
  const here = await freshLab("B05 Lab");
  const file = await send("b05.xlsx", await workbook([plain("Projector", null, 4)], [{ ending: "2026-09-25", rows: [["Projector", null, 1, "Not working", "Battery Issue", "Repair"], ["Projector", null, 1, "Not working", "Display Issue", "Repair"], ["Projector", null, 2, "Working"]] }]));
  const done = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": here }, weeks: { "WEEK 2026-09-25": "2026-09-25" } });
  expect(done).toMatchObject({ issuesRaised: 2, workRaised: 2 });
  const [projector] = await one<{ id: string }>("select id from items where lab_id = $1", [here]);
  const issues = await issuesOf(projector!.id);
  const work = await workOf(projector!.id);
  expect(work.map((order) => [order.title, issues.find((issue) => issue.id === order.issue_id)?.types])).toEqual([["Repair", "Battery Issue"], ["Repair", "Display Issue"]]);
});

test("96-N02: rows merged into one work order take the most urgent priority, the earliest date, and keep every row's words", async () => {
  const here = await freshLab("N02 Lab");
  const file = await send("n02.xlsx", await workbook([plain("Switch", null, 6)], [{ ending: "2026-09-25", rows: [
    ["Switch", null, 2, "Not working", "Power Issue", "Needs Repair", "Low", "Nobody Known", "2026-11-20", "Open", "first bench"],
    ["Switch", null, 1, "Not working", "Power Issue", "Needs Repair", "Critical", "Faris", "2026-10-15", "Open", "by the door"],
    ["Switch", null, 3, "Working"],
  ] }]));
  await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": here }, weeks: { "WEEK 2026-09-25": "2026-09-25" } });
  const [item] = await one<{ id: string }>("select id from items where lab_id = $1", [here]);
  expect(await issuesOf(item!.id)).toMatchObject([{ types: "Power Issue", affected: 3 }]);
  const [order] = await workOf(item!.id);
  expect(order).toMatchObject({ title: "Needs Repair", priority: "Critical", owner: null, due: "2026-10-15" });
  expect(order!.description).toContain("Row 5 (2): first bench Owner in the workbook: Nobody Known.");
  expect(order!.description).toContain("Row 6 (1): by the door Owner in the workbook: Faris.");
});

test("96-N01 and N03: renamed 'nothing' choices still mean nothing, an archived choice is said, and a named owner is kept in words", async () => {
  const here = await freshLab("N01 Lab");
  await formerStaff(t, "Sam Tan");
  await t.owner.query("insert into users (name) select name from users where name = 'Sam Tan'");
  await t.owner.query("update ref_options set label = 'All clear' where seed_key = 'issue_types.no_issue'");
  await t.owner.query("update ref_options set label = 'Leave as is' where seed_key = 'required_actions.no_action_needed'");
  await t.owner.query("update ref_options set archived_at = now() where seed_key = 'issue_types.unknown_issue'");
  try {
    const file = await send("n01.xlsx", await workbook([plain("Router", null, 4)], [{ ending: "2026-09-25", rows: [
      ["Router", null, 1, "Working", "All clear", "Leave as is"],
      ["Router", null, 1, "Needs repair", "Makes a noise", null],
      ["Router", null, 1, "Not working", "Power Issue", "Needs Repair", null, "Sam Tan"],
      ["Router", null, 1, "Working"],
    ] }]));
    const preview = await runJob<WorkbookPreview>("workbook.read", { fileId: file });
    expect(preview.work.map((entry) => [entry.row, entry.issueType, entry.action, entry.owner])).toEqual([[7, "Power Issue", "Needs Repair", "Sam Tan"]]);
    expect(preview.problems.map((problem) => problem.message)).toEqual(['Router: what this row reports cannot be raised, because "Makes a noise" matches no issue type, and Unknown Issue is archived. Restore that choice under Reference lists, or raise it by hand.']);
    const done = await runJob<ImportResult>("workbook.import", { fileId: file, rooms: { "C7-3-C": here }, weeks: { "WEEK 2026-09-25": "2026-09-25" } });
    expect(done).toMatchObject({ issuesRaised: 1, workRaised: 1 });
    expect(done.skipped.map((entry) => entry.reason)).toEqual(['Row 6: what it reports was not raised, because "Makes a noise" matches no issue type, and Unknown Issue is archived.']);
    const [item] = await one<{ id: string }>("select id from items where lab_id = $1", [here]);
    const [order] = await workOf(item!.id);
    expect(order).toMatchObject({ owner: null });
    expect(order!.description).toContain("Owner in the workbook: Sam Tan.");
  } finally {
    await t.owner.query("update ref_options set label = 'No Issue' where seed_key = 'issue_types.no_issue'");
    await t.owner.query("update ref_options set label = 'No Action Needed' where seed_key = 'required_actions.no_action_needed'");
    await t.owner.query("update ref_options set archived_at = null where seed_key = 'issue_types.unknown_issue'");
  }
});

test("96-B04: an import interrupted and resumed after its lists changed stops before writing anything", async () => {
  const here = await freshLab("B04 Lab");
  const file = await send("b04.xlsx", await workbook([plain("Hub", null, 2), plain("Dock", null, 2)], [{ ending: "2026-09-25", rows: [["Hub", null, 2, "Not working", "No power", null], ["Dock", null, 2, "Not working", "Display Issue", null]] }]));
  const payload = { fileId: file, rooms: { "C7-3-C": here }, weeks: { "WEEK 2026-09-25": "2026-09-25" } };
  const whole = await runJob<ImportResult>("workbook.import", payload);
  expect(whole).toMatchObject({ created: 2, issuesRaised: 2 });
  const saved = (await one<{ state: Record<string, unknown> }>("select state from jobs where kind = 'workbook.import' order by created_at desc limit 1"))[0]!.state;
  expect(typeof saved.planFingerprint).toBe("string");
  expect(saved.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(whole).not.toHaveProperty("planFingerprint"); // kept in the job's own state, not handed out
  // the same job, interrupted after its first step; meanwhile the choice its first fault maps to is archived
  const { job } = await startJob("workbook.import", payload);
  await t.owner.query("update jobs set state = $2::jsonb, done = 1 where id = $1", [job.id, JSON.stringify({ ...saved, next: 1 })]);
  await t.owner.query("update ref_options set archived_at = now() where seed_key = 'issue_types.power_issue'");
  try {
    const count = async () => (await one<{ n: number }>("select (select count(*) from issues) + (select count(*) from work_orders) + (select count(*) from observations) as n"))[0]!.n;
    const before = await count();
    await kick(t.db);
    const stopped = await getJob(t.db, t.admin, job.id);
    expect(stopped.status).toBe("failed");
    expect(stopped.error).toContain("have changed since its progress was saved");
    expect(await count()).toBe(before);
  } finally {
    await t.owner.query("update ref_options set archived_at = null where seed_key = 'issue_types.power_issue'");
  }
});