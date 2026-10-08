/** The six findings of the audit of 5bf03c3 (H01 to H06). H04 is in tests/unit/uploads.test.ts. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { fieldsFor } from "@/lib/server/custom-fields";
import { storeFile } from "@/lib/server/files";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import { readWorkbook } from "@/lib/server/workbook";
import { stepId, type ImportResult } from "@/lib/server/workbook-import";
import { inspectArchive, loadGrids } from "@/lib/server/workbook-load";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number } };
let t: TestDb;
let a: string;
let b: string;
let dir: string;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const make = (labId: string, name: string) => mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual" });
const version = async (id: string) => (await t.owner.query("select version from items where id = $1", [id])).rows[0].version as number;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_round5");
  a = (await addLab(t, "Round Five A")).lab.id;
  b = (await addLab(t, "Round Five B")).lab.id;
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("H01: a seat cannot be given to a part while the equipment it is fitted in is on a transfer", async () => {
  const active = (await t.owner.query("select id from ref_options where seed_key like '%lifecycle_status.active' limit 1")).rows[0].id;
  const licence = (await mutate<{ licence: { id: string } }>(t.db, t.admin, "licence.create", { labId: a, name: "Analyser suite", seats: 2, facets: { lifecycle_status: active } })).licence;
  const pc = await make(a, "Travelling PC");
  const card = await make(a, "Travelling card");
  await mutate(t.db, t.admin, "item.attach", { id: card.item.id, expectedVersion: card.item.version, parentId: pc.item.id });
  await mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: a, toLabId: b, lines: [{ itemId: pc.item.id }] });
  // the card itself is not marked as in transit, but it is on its way with the PC
  expect((await t.owner.query("select transit_order_id from items where id = $1", [card.item.id])).rows[0].transit_order_id).toBeNull();
  const refused = await failure(mutate(t.db, t.admin, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: card.item.id }));
  expect(refused.code).toBe("IN_TRANSIT");
  expect((await t.owner.query("select count(*)::int as n from licence_seats where item_id = $1", [card.item.id])).rows[0].n).toBe(0);
  // and it waits for anyone who is moving or fitting equipment, instead of slipping in between their check and their write
  const still = await make(a, "Stationary PC");
  const mover = await t.owner.connect();
  await mover.query("begin");
  await mover.query("select pg_advisory_xact_lock(81421, 1)");
  const assigning = mutate(t.db, t.admin, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: still.item.id });
  expect(await Promise.race([assigning.then(() => "done"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 350))])).toBe("waiting");
  await mover.query("commit");
  mover.release();
  await assigning;
});

const sheetBytes = async (fill: (sheet: ExcelJS.Worksheet) => void) => {
  const book = new ExcelJS.Workbook();
  fill(book.addWorksheet("WEEK 2026-09-18"));
  return Buffer.from(await book.xlsx.writeBuffer());
};

test("H02: an archive whose directory does not say exactly what it holds is refused, not repaired", async () => {
  const good = await sheetBytes((sheet) => {
    sheet.getRow(1).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition"];
    sheet.getRow(2).values = ["R", "Thing", 1, "Available", "Working"];
  });
  const { entries } = inspectArchive(good);
  const end = good.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const declare = (count: number) => {
    const copy = Buffer.from(good);
    copy.writeUInt16LE(count, end + 8);
    copy.writeUInt16LE(count, end + 10);
    return copy;
  };
  // The end record claims no entries, or one fewer than there are. A lenient reader would still load them all.
  for (const forged of [declare(0), declare(entries - 1), declare(entries + 1)]) {
    expect(() => inspectArchive(forged)).toThrow(/could not be read as an Excel workbook/);
    await expect(loadGrids(forged)).rejects.toThrow(/could not be read as an Excel workbook/); // refused in the worker, before the spreadsheet library sees it
  }
  // a directory that does not end where the end record begins, and bytes after the end record
  const shifted = Buffer.from(good);
  shifted.writeUInt32LE(shifted.readUInt32LE(end + 12) - 1, end + 12);
  expect(() => inspectArchive(shifted)).toThrow(/could not be read/);
  expect(() => inspectArchive(Buffer.concat([good, Buffer.from("extra")]))).toThrow(/could not be read/);
  // a local entry that disagrees with the directory about its own name
  const renamed = Buffer.from(good);
  renamed.write("X", 30, "latin1");
  expect(() => inspectArchive(renamed)).toThrow(/could not be read/);
  expect((await loadGrids(good))[0]!.rows.get(2)!.get(2)).toBe("Thing");
});

test("H06: a room written once in a merged cell is the room of every row it covers", async () => {
  const bytes = await sheetBytes((sheet) => {
    sheet.getRow(1).values = ["Week ending", null, new Date("2026-09-18T00:00:00Z"), "Prepared by", "faris"];
    sheet.mergeCells("A1:B1"); // the label spans two cells; the date is the next cell that holds something of its own
    sheet.getRow(3).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition"];
    sheet.getRow(4).values = ["C7-3-C", "Monitor", 8, "Available", "Working"];
    sheet.getRow(5).values = [null, "Keyboard", 8, "Available", "Working"];
    sheet.getRow(6).values = [null, "Mouse", 7, "Available", "Not tested"];
    sheet.mergeCells("A4:A6");
    sheet.getRow(7).values = [null, "No room at all", 1, "Available", "Working"]; // genuinely blank, not merged
  });
  const book = await readWorkbook(bytes);
  const week = book.weeks[0]!;
  expect(week.rows.map((row) => [row.room, row.item, row.quantity])).toEqual([["C7-3-C", "Monitor", 8], ["C7-3-C", "Keyboard", 8], ["C7-3-C", "Mouse", 7]]);
  expect(week).toMatchObject({ statedDate: "2026-09-18", weekEnding: "2026-09-18", preparedBy: "faris", skipped: 1 });
  // a blank room cell that is not part of a merge is not filled in from the row above
  expect(book.problems.map((problem) => problem.message)).toEqual(["No room at all has no room, so it cannot be placed in a lab."]);
});

test("H03: an import begun before import.ensureItem existed resumes without resending a different request under a used identity", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("WEEK 2026-09-18");
  sheet.getRow(1).values = ["Week ending", new Date("2026-09-18T00:00:00Z")];
  sheet.getRow(3).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition", "Date checked"];
  sheet.getRow(4).values = ["R", "Legacy Thing", 3, "Available", "Working", new Date("2026-09-18T00:00:00Z")];
  sheet.getRow(5).values = ["R", "Second Thing", 2, "Available", "Working", new Date("2026-09-18T00:00:00Z")];
  const file = await storeFile(t.db, t.admin, { name: "legacy.xlsx", bytes: Buffer.from(await book.xlsx.writeBuffer()), purpose: "import" });
  const payload = { fileId: file.id, rooms: { R: a }, weeks: { "WEEK 2026-09-18": "2026-09-18" } };
  const job = (await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind: "workbook.import", payload })).job;
  // As the earlier version left it: old-format state, and its first step (an item.create under the old identity)
  // committed just before the host stopped, so the checkpoint still says "nothing done".
  await t.owner.query(`update jobs set state = '{"next":0,"created":0,"existing":0,"recorded":0,"skipped":[]}' where id = $1`, [job.id]);
  const old = await mutate<One>(t.db, t.admin, "item.create", { labId: a, kind: "equipment", name: "Legacy Thing", tracking: "group", quantity: 3, inLabSince: "2026-09-12" }, stepId(job.id, "item:r:legacy thing"));
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  expect(done).toMatchObject({ status: "done", error: null }); // not MUTATION_CHANGED
  expect(done.result as ImportResult).toMatchObject({ created: 2, existing: 0, recorded: 2, skipped: [] });
  const things = (await t.owner.query("select i.id, n.name from items i join item_names n on n.id = i.name_id where i.lab_id = $1 and n.name in ('Legacy Thing','Second Thing') order by n.name", [a])).rows;
  expect(things.map((row) => row.name)).toEqual(["Legacy Thing", "Second Thing"]); // one of each: the committed record was adopted
  expect(things[0].id).toBe(old.item.id);

  // a saved step that does not belong to the item the workbook now names stops the job for review
  const other = (await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind: "workbook.import", payload })).job;
  await t.owner.query(`update jobs set state = '{"next":0,"created":0,"existing":0,"recorded":0,"skipped":[]}' where id = $1`, [other.id]);
  await mutate(t.db, t.admin, "item.create", { labId: b, kind: "equipment", name: "Something else", tracking: "individual" }, stepId(other.id, "item:r:legacy thing"));
  await kick(t.db);
  expect((await getJob(t.db, t.admin, other.id)).error).toContain("begun by an earlier version");
});

test("H05: the definitions an item is validated against are the ones that are held, read and locked in one statement", async () => {
  const option = async (field: string, label: string, parentId?: string) => (await mutate<{ option: { id: string } }>(t.db, t.admin, "ref.create", { field, label, parentId })).option.id;
  const group = await option("product_group", "Round5 group");
  const type = await option("product_type", "Round5 type", await option("product_category", "Round5 category", group));
  type F = { field: { id: string; version: number } };
  const onType = (await mutate<F>(t.db, t.admin, "customField.create", { scopeId: type, label: "Zeta", kind: "choice", choices: ["One", "Two"] })).field;
  const onGroup = (await mutate<F>(t.db, t.admin, "customField.create", { scopeId: group, label: "Alpha", kind: "text" })).field;
  const archived = (await mutate<F>(t.db, t.admin, "customField.create", { scopeId: type, label: "Restored later", kind: "choice", choices: ["Old", "New"] })).field;
  await mutate(t.db, t.admin, "customField.archive", { id: archived.id, expectedVersion: archived.version });

  const editor = await t.owner.connect();
  await editor.query("set lock_timeout = '250ms'");
  await t.db.transaction(async (tx) => {
    const held = await fieldsFor(tx, type, true);
    expect(held.map((field) => field.label)).toEqual(["Alpha", "Zeta"]); // same order as the unlocked read: group first, then type
    // every definition returned is held: neither can be changed while this transaction is open
    for (const id of [onType.id, onGroup.id]) await expect(editor.query("update custom_fields set required = required where id = $1", [id])).rejects.toMatchObject({ code: "55P03" });
    // one that was not returned (it is archived) is not part of the validation, and is not held
    await editor.query("update custom_fields set archived_at = null where id = $1", [archived.id]);
    await editor.query(`update custom_fields set choices = '["New"]' where id = $1`, [archived.id]);
  });
  editor.release();
  // restored and narrowed while the first transaction was open: the next validation reads and holds it as it is now
  const item = await make(a, "Round5 item");
  const stale = await failure(mutate(t.db, t.admin, "item.update", { id: item.item.id, expectedVersion: await version(item.item.id), name: "Round5 item", productTypeId: type, custom: { [archived.id]: "Old" } }));
  expect(stale.issues[0]?.message).toContain("Choose one of the listed answers");
});

test("I01: an archive with a second end record hidden in its comment is refused, so the check and the reader cannot disagree", async () => {
  const good = await sheetBytes((sheet) => {
    sheet.getRow(1).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition"];
    sheet.getRow(2).values = ["R", "Thing", 1, "Available", "Working"];
  });
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const end = good.lastIndexOf(signature);
  const directory = good.readUInt32LE(end + 16);
  // The comment of the real end record holds another directory and another end record, then one byte of padding.
  // Judged by "the comment reaches the end of the file", only the outer record qualifies, and the outer archive is
  // perfectly well formed and small. A reader that takes the last signature would use the hidden one instead.
  const hidden = Buffer.concat([good.subarray(directory, end), good.subarray(end, end + 22), Buffer.from([0])]);
  hidden.writeUInt16LE(0, hidden.length - 3); // the hidden record claims no comment, so it does not reach the end
  const forged = Buffer.concat([good.subarray(0, end + 22), hidden]);
  forged.writeUInt16LE(hidden.length, end + 20);
  expect(forged.lastIndexOf(signature)).toBeGreaterThan(end); // there really are two candidates
  expect(() => inspectArchive(forged)).toThrow(/could not be read as an Excel workbook/);
  await expect(loadGrids(forged)).rejects.toThrow(/could not be read as an Excel workbook/);
  // names a reader would rewrite are refused as well
  const slashed = Buffer.from(good);
  const firstName = slashed.readUInt16LE(directory + 28);
  slashed.write("/", directory + 46, "latin1");
  slashed.write("/", slashed.readUInt32LE(directory + 42) + 30, "latin1");
  expect(firstName).toBeGreaterThan(1);
  expect(() => inspectArchive(slashed)).toThrow(/could not be read/);
});

test("I02: progress saved against an earlier reading of the workbook is stopped before anything is written", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("WEEK 2026-09-18");
  sheet.getRow(1).values = ["Week ending", new Date("2026-09-18T00:00:00Z")];
  sheet.getRow(3).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition"];
  sheet.getRow(4).values = ["M", "Plan Monitor", 2, "Available", "Working"];
  sheet.getRow(5).values = [null, "Plan Keyboard", 2, "Available", "Working"];
  sheet.getRow(6).values = [null, "Plan Mouse", 2, "Available", "Working"];
  sheet.mergeCells("A4:A6"); // the earlier reader saw only the Monitor row; this one sees all three, in another order
  const file = await storeFile(t.db, t.admin, { name: "plan.xlsx", bytes: Buffer.from(await book.xlsx.writeBuffer()), purpose: "import" });
  const payload = { fileId: file.id, rooms: { M: b }, weeks: { "WEEK 2026-09-18": "2026-09-18" } };
  const count = async () => (await t.owner.query("select (select count(*) from items i join item_names n on n.id = i.name_id where n.name like 'Plan %')::int as items, (select count(*) from inspections where lab_id = $1)::int as weeks", [b])).rows[0];
  const before = await count();
  // both identity formats, each with one step marked done under the old plan
  for (const saved of [`{"v":2,"next":1,"created":1,"existing":0,"recorded":0,"skipped":[],"items":{}}`, `{"next":1,"created":1,"existing":0,"recorded":0,"skipped":[]}`]) {
    const job = (await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind: "workbook.import", payload })).job;
    await t.owner.query("update jobs set state = $2::jsonb, done = 1 where id = $1", [job.id, saved]);
    await kick(t.db);
    const stopped = await getJob(t.db, t.admin, job.id);
    expect(stopped.status).toBe("failed");
    expect(stopped.error).toContain("read the workbook differently");
    expect(await count()).toEqual(before); // nothing was written, and nothing counted twice
  }
  // a new import of the same workbook reads all three rows and records each exactly once
  const fresh = (await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind: "workbook.import", payload })).job;
  await kick(t.db);
  expect((await getJob(t.db, t.admin, fresh.id)).result as ImportResult).toMatchObject({ created: 3, existing: 0, recorded: 3, skipped: [] });
  // and its own checkpoints carry the plan version, so it can be resumed
  expect((await t.owner.query("select state ->> 'planVersion' as plan from jobs where id = $1", [fresh.id])).rows[0].plan).toBe("1");
});