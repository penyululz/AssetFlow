/** Importing a weekly-report workbook: reading it without guessing, and recording it without overwriting or repeating. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { storeFile } from "@/lib/server/files";
import { getWeek } from "@/lib/server/inspections";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import { readWorkbook } from "@/lib/server/workbook";
import type { ImportResult, WorkbookPreview } from "@/lib/server/workbook-import";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let lab: string;
let tech: Actor;
let dir: string;
let fileId: string;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

const HEAD = ["Record ID", "Room", "Equipment / item", "Quantity", "Availability", "Condition", "Asset / unit ID(s)", "Date checked", "Fault category", "Required action", "Action owner", "Target date", "Resolution status", "Resolution date", "Remarks", "Resolution notes"];
type Entry = [room: string, item: string, quantity: unknown, availability: string | null, condition: string | null, fault?: string, action?: string, remarks?: string];
const day = (date: string) => new Date(`${date}T00:00:00Z`);

/** A workbook laid out like the labs' own: instructions, a register, a blank template and weekly tabs with their entries from row 43. */
async function workbook(weeks: { name: string; stated: string | null; checked: string; by: string; rows: Entry[] }[]) {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("START HERE").addRow(["Reusable Weekly Laboratory Report"]);
  const template = book.addWorksheet("WEEKLY TEMPLATE");
  template.getRow(42).values = HEAD;
  for (const week of weeks) {
    const sheet = book.addWorksheet(week.name);
    sheet.getRow(1).values = ["Weekly Laboratory Equipment Report"];
    sheet.getRow(3).values = ["Week ending", week.stated ? day(week.stated) : null, null, "Prepared by", week.by];
    sheet.getRow(11).values = ["Room", "Logged", "Available", "Working"]; // the room summary: has "Room" but not the entry headings
    sheet.getRow(42).values = HEAD;
    week.rows.forEach(([room, item, quantity, availability, condition, fault, action, remarks], index) => {
      sheet.getRow(43 + index).values = [`REC-${index + 1}`, room, item, quantity as never, availability, condition, null, day(week.checked), fault ?? "None", action ?? "No action", "Lab Coordinator", null, "Not required", null, remarks ?? null, null];
    });
    sheet.getRow(60).getCell(18).value = { formula: 'IF(B60="","",1)' } as never; // leftover formulas below the entries
  }
  const register = book.addWorksheet("ITEM REGISTER");
  register.getRow(5).values = ["Item ID", "Room", "Equipment type", "Equipment / item", "Baseline quantity", "Brand / model", "Asset / unit ID(s)", "Serial number(s)", "Station / storage", "Date added", "Active", "Register notes"];
  register.getRow(6).values = ["ITM-1", "C7-3-C", "Monitor", "VGA-only monitor", 8, null, null, null, null, null, "Yes"];
  register.getRow(7).values = ["ITM-2", "C7-3-C", "Network tool", "Network cable tester", 5, "Fluke", null, null, null, null, "Yes"];
  register.getRow(8).values = ["ITM-3", "C7-3-C", "Network tool", "Retired tester", 2, null, null, null, null, null, "No"];
  register.getRow(9).values = ["ITM-4", "C6-3-C", "Cable", "HDMI cable", 5, null, null, null, null, null, "Yes"];
  return Buffer.from(await book.xlsx.writeBuffer());
}

const WEEKS = [
  {
    name: "WEEK 2026-09-18", stated: "2026-09-18", checked: "2026-09-18", by: "faris",
    rows: [
      ["C7-3-C", "VGA-only monitor", 9, "Available", "Working"],
      ["C7-3-C", "VGA-only monitor", 3, "Available", "Not tested", "Requires functional test"],
      ["C7-3-C", "Network cable tester", 4, "Available", "Working"],
      ["C7-3-C", "Network cable tester", 1, "Missing", "Missing", "None", "No action", "Last seen in August"],
      ["C7-3-C", "Server rack", 1, "Available", "Working"],
      ["C7-3-C", "Mystery box", 2, "Available", null], // no condition: must not become "working"
      ["C7-3-C", "Old projector", 1, "Retired", "Not working"], // no equivalent
      ["C7-3-C", "Patch cable", "many", "Available", "Working"], // not a number
      ["C6-3-C", "HDMI cable", 5, "Available", "Working"], // a room that will not be imported
    ] as Entry[],
  },
  { name: "WEEK 2026-09-25", stated: "2026-09-25", checked: "2026-09-25", by: "FARIS", rows: [["C7-3-C", "VGA-only monitor", 12, "Available", "Needs repair", "Display / no image", "Repair"], ["C7-3-C", "Network cable tester", 6, "Available", "Working"]] as Entry[] },
  // named for 2 October, but the cell and the rows say 10 February: day and month swapped
  { name: "WEEK 2026-10-02", stated: "2026-02-10", checked: "2026-02-10", by: "FARIS", rows: [["C7-3-C", "VGA-only monitor", 12, "Available", "Working"]] as Entry[] },
];

const startJob = (kind: string, payload: unknown, actor: Actor = t.admin) => mutate<{ job: Job }>(t.db, actor, "job.start", { kind, payload });
async function runJob<R>(kind: string, payload: unknown): Promise<{ job: Job; result: R }> {
  const { job } = await startJob(kind, payload);
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  return { job: done, result: done.result as R };
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_workbook");
  lab = (await addLab(t, "Network Lab")).lab.id;
  await t.owner.query("update labs set code = 'C7-3-C' where id = $1", [lab]);
  tech = await addUser(t, "technician", "Import Tech", [lab]);
  // The lab already has a record of the server rack, made today: it does not go back to September.
  await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Server rack", tracking: "individual" });
  fileId = (await storeFile(t.db, t.admin, { name: "weekly lab report.xlsx", bytes: await workbook(WEEKS), purpose: "import" })).id;
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("reading a workbook lists what it holds and every row that cannot be used, and guesses nothing", async () => {
  const book = await readWorkbook(await workbook(WEEKS));
  expect(book.rooms).toEqual(["C6-3-C", "C7-3-C"]);
  expect(book.register.map((row) => [row.item, row.baseline, row.active])).toEqual([["VGA-only monitor", 8, true], ["Network cable tester", 5, true], ["Retired tester", 2, false], ["HDMI cable", 5, true]]);
  expect(book.weeks.map((week) => [week.sheet, week.weekEnding, week.rows.length, week.skipped])).toEqual([["WEEK 2026-09-18", "2026-09-18", 6, 3], ["WEEK 2026-09-25", "2026-09-25", 2, 0], ["WEEK 2026-10-02", null, 1, 0]]);
  const first = book.weeks[0]!;
  expect(first.preparedBy).toBe("faris");
  expect(first.rows[1]).toMatchObject({ item: "VGA-only monitor", quantity: 3, presence: "present", condition: "not_tested", note: "Fault: Requires functional test. Owner: Lab Coordinator." });
  expect(first.rows[3]).toMatchObject({ presence: "missing", condition: "not_tested", note: "Owner: Lab Coordinator. Remarks: Last seen in August." });
  const said = book.problems.map((problem) => `${problem.sheet} ${problem.row ?? ""}: ${problem.message}`);
  expect(said).toContainEqual("WEEK 2026-09-18 48: Mystery box: no condition is given. It is not assumed to be working.");
  expect(said.find((line) => line.includes("Old projector"))).toContain('availability "Retired" has no equivalent');
  expect(said.find((line) => line.includes("Patch cable"))).toContain('"many" is not a whole number');
  // the swapped date is reported, not resolved
  expect(book.weeks[2]).toMatchObject({ nameDate: "2026-10-02", statedDate: "2026-02-10", weekEnding: null });
  expect(book.weeks[2]!.dateNote).toContain("named for 2 October 2026 but its Week ending cell says 10 February 2026");
  await expect(readWorkbook(Buffer.from("not a workbook"))).rejects.toThrow();
});

test("only an administrator imports; the first job only reads", async () => {
  expect((await failure(startJob("workbook.read", { fileId }, tech))).status).toBe(403);
  const { job, result } = await runJob<WorkbookPreview>("workbook.read", { fileId });
  expect(job).toMatchObject({ status: "done", message: "Read 3 weekly tabs and 4 items. Nothing has been imported yet." });
  expect(result.rooms).toEqual([{ room: "C6-3-C", items: 1, suggestedLabId: null }, { room: "C7-3-C", items: 3, suggestedLabId: lab }]);
  expect(result.weeks.map((week) => [week.sheet, week.weekEnding])).toEqual([["WEEK 2026-09-18", "2026-09-18"], ["WEEK 2026-09-25", "2026-09-25"], ["WEEK 2026-10-02", null]]);
  // the register says 8 monitors but two weeks logged 12: that is shown, and 12 is what a record would be made with
  expect(result.items.find((item) => item.item === "VGA-only monitor")).toMatchObject({ baseline: 8, largestWeek: 12, quantity: 12, inRegister: true });
  expect(result.problemCount).toBe(4);
  expect((await t.owner.query("select count(*)::int as n from items where lab_id = $1", [lab])).rows[0].n).toBe(1); // nothing was made
  expect((await t.owner.query("select count(*)::int as n from inspections")).rows[0].n).toBe(0);
});

test("the import needs a lab for a room and a Friday for each tab", async () => {
  const ask = (payload: Record<string, unknown>) => failure(startJob("workbook.import", { fileId, ...payload }));
  expect((await ask({ rooms: {}, weeks: {} })).issues[0]?.path).toBe("rooms");
  expect((await ask({ rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-10-02": "2026-02-10" } })).issues[0]?.message).toContain("end on a Friday");
  expect((await ask({ rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-09-18": "2026-09-18", "WEEK 2026-09-25": "2026-09-18" } })).issues[0]?.message).toContain("same week");
  expect((await ask({ rooms: { "C7-3-C": lab, "C6-3-C": lab }, weeks: {} })).issues[0]?.message).toContain("different lab");
  expect((await ask({ rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-09-18": "2099-01-02" } })).issues[0]?.message).toContain("not started");
  expect((await failure(startJob("workbook.import", { fileId, rooms: { "C7-3-C": lab }, weeks: {} }, tech))).status).toBe(403);
});

test("importing makes the missing records, records each week as a draft, skips what it cannot use and says why", async () => {
  const payload = { fileId, rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-09-18": "2026-09-18", "WEEK 2026-09-25": "2026-09-25", "WEEK 2026-10-02": "2026-10-02" } };
  const { job, result } = await runJob<ImportResult>("workbook.import", payload);
  expect(job).toMatchObject({ status: "done", error: null });
  // records: monitors and testers are made; the server rack exists; Retired tester is inactive in the register and in no week
  expect(result).toMatchObject({ created: 2, existing: 1, recorded: 5 });
  const made = (await t.owner.query("select n.name, i.quantity, i.tracking, to_char(i.in_lab_since, 'YYYY-MM-DD') as since, i.notes from items i join item_names n on n.id = i.name_id where i.lab_id = $1 order by n.name", [lab])).rows;
  expect(made.map((row) => [row.name, row.quantity, row.tracking, row.since])).toEqual([["Network cable tester", 6, "group", "2026-09-12"], ["Server rack", 1, "individual", null], ["VGA-only monitor", 12, "group", "2026-09-12"]]);
  expect(made[2].notes).toContain("The register's baseline was 8; one week logged 12.");
  // the C6-3-C room was not mapped, so nothing of it exists
  expect(made.some((row) => row.name === "HDMI cable")).toBe(false);

  const september = await getWeek(t.db, t.admin, lab, "2026-09-18");
  expect(september.inspection).toMatchObject({ status: "draft" }); // never submitted by the import
  const monitors = september.rows.find((row) => row.item.name === "VGA-only monitor")!;
  expect(monitors.current!.groups.map((group) => [group.quantity, group.presence, group.condition])).toEqual([[9, "present", "working"], [3, "present", "not_tested"]]);
  expect(monitors.current!.groups[1]!.note).toBe('Imported from "weekly lab report.xlsx", tab WEEK 2026-09-18, row 44; checked 2026-09-18 by faris. Fault: Requires functional test. Owner: Lab Coordinator.');
  expect(monitors.assumed).toBe(true); // the record's September state is what the workbook said, and is marked so
  const testers = september.rows.find((row) => row.item.name === "Network cable tester")!;
  expect(testers.current!.groups.map((group) => [group.quantity, group.presence, group.condition])).toEqual([[4, "present", "working"], [1, "missing", "not_tested"]]);
  expect(testers.uncheckedQuantity).toBe(1); // six on record, five logged: the sixth is not made up
  expect(september.totals.working).toBe(13);

  const why = Object.fromEntries(result.skipped.map((entry) => [`${entry.sheet} ${entry.item}`, entry.reason]));
  expect(why["WEEK 2026-09-18 Server rack"]).toContain("does not go back to that week");
  expect(Object.keys(why)).toEqual(["WEEK 2026-09-18 Server rack"]);
  expect((await getWeek(t.db, t.admin, lab, "2026-10-02")).rows.find((row) => row.item.name === "VGA-only monitor")!.current!.groups[0]).toMatchObject({ quantity: 12, condition: "working" });

  // the same job picked up again after an interruption, with nothing remembered, repeats no step
  const counts = async () => (await t.owner.query("select (select count(*) from items)::int as items, (select count(*) from observations)::int as observations, (select count(*) from inspections)::int as weeks")).rows[0];
  const before = await counts();
  await t.owner.query("update jobs set status = 'running', heartbeat_at = now() - interval '10 minutes', state = null, done = 0, finished_at = null where id = $1", [job.id]);
  await kick(t.db);
  expect((await getJob(t.db, t.admin, job.id)).result).toMatchObject({ created: 2, existing: 1, recorded: 5 });
  expect(await counts()).toEqual(before);

  // importing the same workbook a second time changes nothing and says so
  const again = await runJob<ImportResult>("workbook.import", payload);
  expect(again.result).toMatchObject({ created: 0, existing: 3, recorded: 0 });
  expect(again.result.skipped.filter((entry) => entry.reason.includes("already has a result"))).toHaveLength(5);
  expect(await counts()).toEqual(before);

  // a week that has been submitted is not touched
  await t.owner.query("update inspections set status = 'submitted' where lab_id = $1 and week_ending = '2026-09-25'", [lab]);
  await t.owner.query("delete from observations where inspection_id = (select id from inspections where lab_id = $1 and week_ending = '2026-09-25')", [lab]);
  const third = await runJob<ImportResult>("workbook.import", { fileId, rooms: { "C7-3-C": lab }, weeks: { "WEEK 2026-09-25": "2026-09-25" } });
  expect(third.result.recorded).toBe(0);
  expect(third.result.skipped.every((entry) => entry.reason.includes("already been submitted"))).toBe(true);
});
