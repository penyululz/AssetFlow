/**
 * Importing a list somebody already keeps: read, matched, checked against the records, imported and undone.
 * A row is added once, left out with a reason, or its odd values are kept in the notes. Never dropped quietly.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { ListCheck, ListResult, ListSettings, ListTab, ListUndoResult } from "@/lib/domain/asset-list";
import { storeFile } from "@/lib/server/files";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import type { ImportResult, WorkbookPreview } from "@/lib/server/workbooks/workbook-import";
import { listBook, takeSuggestions } from "../helpers/lists";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_assetlist");
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

const send = async (name: string, bytes: Buffer) => (await storeFile(t.db, t.admin, { name, bytes, purpose: "import" })).id;
async function run<R>(kind: string, payload: unknown): Promise<{ job: Job; result: R }> {
  const { job } = await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind, payload });
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  return { job: done, result: done.result as R };
}
/** Reads a file and takes every suggestion, as somebody in a hurry would. */
async function read(name: string, bytes: Buffer, chosen: Partial<ListSettings> = {}) {
  const fileId = await send(name, bytes);
  const { job, result } = await run<WorkbookPreview>("workbook.read", { fileId });
  expect(job.error).toBeNull();
  return { fileId, preview: result, tab: result.list![0]!, settings: takeSuggestions(fileId, result.list![0]!, chosen) };
}
const records = async (labId: string) =>
  (await t.owner.query(
    `select i.tag, n.name, i.kind, i.tracking, i.quantity, i.stock_unit, i.brand, i.model, i.serial, i.asset_number, to_char(i.purchase_date,'YYYY-MM-DD') as bought, i.purchase_supplier as supplier,
       i.unit_cost_minor::int as cost, i.currency, to_char(i.warranty_end,'YYYY-MM-DD') as warranty, i.notes, pt.label as type, p.name as place, pp.name as inside, pe.name as person, i.location, i.whole_site
     from items i join item_names n on n.id = i.name_id left join ref_options pt on pt.id = i.product_type_id left join places p on p.id = i.place_id left join places pp on pp.id = p.parent_id left join people pe on pe.id = i.person_id
     where i.lab_id = $1 and i.archived_at is null order by i.created_at, n.name`, [labId])).rows;
const siteNamed = async (name: string) => (await t.owner.query("select id from labs where name = $1", [name])).rows[0]?.id as string;

const HEADINGS = ["No.", "Equipment", "Category", "Make", "Model", "S/N", "Qty", "Location", "Assigned to", "Purchase date", "Price (RM)", "Vendor", "Warranty until", "Condition"];
const OWN: (string | number | Date | null)[][] = [
  ["Riverside Makerspace: equipment list", null],
  [],
  HEADINGS,
  [1, "Soldering station", "Soldering station", "Hakko", "FX-888D", "HK-1001", 1, "Electronics bench", "Aisha Rahman", new Date(Date.UTC(2024, 2, 14)), 389, "Mekar Tools", "14/03/2027", "Good"],
  [2, "Laptop", "Laptop", "Lenovo", "ThinkPad E14", "PF-2002", 1, "Office", "Ben Ong", "2 May 2023", "RM 3,299.00", "Mekar Tools", null, "Fair"],
  [3, "Safety goggles", "PPE", null, null, "N/A", 24, "Store › Shelf 2", null, null, null, null, null, null],
];

test("an ordinary list is read with its headings, although nothing in it is AssetFlow's own layout", async () => {
  const { preview, tab } = await read("own.xlsx", await listBook(OWN));
  expect(preview).toMatchObject({ rooms: [], weeks: [], items: [], fileName: "own.xlsx" });
  expect(tab).toMatchObject({ tab: "Sheet1", headingRow: 3, rowCount: 5, columnCount: 14 });
  expect(tab.rows[1]!.cells.slice(0, 3)).toEqual(["No.", "Equipment", "Category"]);
});

test("a list goes in with its site, rooms, people, prices and warranties, and nothing it says is lost", async () => {
  const { settings } = await read("own.xlsx", await listBook(OWN), { newSite: "Riverside" });
  const check = await run<ListCheck>("workbook.list.check", settings);
  expect(check.job.error).toBeNull();
  expect(check.result).toMatchObject({ rows: 3, add: 3, units: 26, skippedCount: 0, newSites: ["Riverside"], newPeople: ["Aisha Rahman", "Ben Ong"] });
  expect(check.result.newPlaces).toEqual(["Riverside: Electronics bench", "Riverside: Office", "Riverside: Store", "Riverside: Store › Shelf 2"]);
  expect(check.result.types.find((type) => type.word === "PPE")).toMatchObject({ rows: 1, typeId: null });
  // Checking changes nothing.
  expect(await siteNamed("Riverside")).toBeUndefined();
  expect((await t.owner.query("select count(*)::int as n from people")).rows[0].n).toBe(0);

  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.job.error).toBeNull();
  expect(done.result).toMatchObject({ created: 3, units: 26, skippedCount: 0, peopleCreated: ["Aisha Rahman", "Ben Ong"] });
  expect(done.result.sites).toHaveLength(1);
  expect(done.result.placesCreated).toHaveLength(4);

  const made = await records(done.result.sites[0]!.id);
  expect(made[0]).toMatchObject({ name: "Soldering station", type: "Soldering station", kind: "equipment", tracking: "individual", brand: "Hakko", model: "FX-888D", serial: "HK-1001", bought: "2024-03-14", supplier: "Mekar Tools", cost: 38900, currency: "MYR", warranty: "2027-03-14", place: "Electronics bench", person: "Aisha Rahman", notes: "Condition: Good" });
  expect(made[1]).toMatchObject({ bought: "2023-05-02", cost: 329900, warranty: null, person: "Ben Ong", notes: "Condition: Fair" });
  expect(made[2]).toMatchObject({ tracking: "group", quantity: 24, serial: null, place: "Shelf 2", inside: "Store", person: null, cost: null, type: null, notes: "Category: PPE" });
  // Where a record came from is in its history.
  const origin = (await t.owner.query("select detail from audit_events where action = 'item.import' order by id limit 1")).rows[0].detail;
  expect(origin).toEqual({ file: "own.xlsx", tab: "Sheet1", row: 4 });
});

test("importing the same list again adds nothing and says why, row by row", async () => {
  const labId = await siteNamed("Riverside");
  const { settings } = await read("own again.xlsx", await listBook(OWN), { labId });
  const check = await run<ListCheck>("workbook.list.check", settings);
  expect(check.result).toMatchObject({ add: 0, skippedCount: 3, sameName: 1, newPlaces: [], newPeople: [] });
  expect(check.result.skipped.map((entry) => entry.row)).toEqual([4, 5, 6]);
  expect(check.result.skipped[0]!.message).toMatch(/^Serial number HK-1001 is already on L\d+-\S+ Soldering station\.$/);
  expect(check.result.skipped[2]!.message).toBe("Riverside already has a record called Safety goggles, and this row has no asset tag, asset number or serial number to tell them apart.");
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result).toMatchObject({ created: 0, skippedCount: 3, sites: [], peopleCreated: [], placesCreated: [] });
  expect(await records(labId)).toHaveLength(3);
  // The person may say that a second one really is a second one.
  const second = await run<ListResult>("workbook.list.import", { ...settings, sameName: true });
  expect(second.result).toMatchObject({ created: 1, skippedCount: 2 });
});

test("a .csv file goes the same way, and three alike rows without numbers are three records", async () => {
  const { lab } = await addLab(t, "Csv site");
  const { settings, tab } = await read("tools.csv", Buffer.from("Tool;Asset ID;Price;Purchased\r\nCordless drill;DR-1;\"1.299,00\";31/12/2024\r\nClamp;;;\r\nClamp;;;\r\nClamp;;;\r\n"), { labId: lab.id, kind: "tool" });
  expect(tab.tab).toBe("List");
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result).toMatchObject({ created: 4, skippedCount: 0 });
  const made = await records(lab.id);
  expect(made.map((row) => `${row.kind} ${row.name} ${row.tag}`).sort()).toEqual([`tool Clamp ${lab.code}-T-001`, `tool Clamp ${lab.code}-T-002`, `tool Clamp ${lab.code}-T-003`, "tool Cordless drill DR-1"]);
  expect(made.find((row) => row.tag === "DR-1")).toMatchObject({ cost: 129900, bought: "2024-12-31" });
});

test("rows that cannot be records are left out with the reason", async () => {
  const { lab } = await addLab(t, "Refusals");
  await mutate(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: "Older camera", tag: "CAM-1", assetNumber: "INV 77" });
  const { settings } = await read("mixed.xlsx", await listBook([
    ["Item name", "Asset tag", "Asset number", "Quantity", "Kind", "Stock unit"],
    ["Camera", "cam-1", null, 1, null, null],
    ["Tripod", null, "inv77", 1, null, null],
    ["Lens", "LENS-1", null, 1, null, null],
    ["Lens", "lens-1", null, 1, null, null],
    [null, "X-9", null, 1, null, null],
    ["Old radio", null, null, 0, null, null],
    ["Batteries AA", null, null, null, "Consumable", "packs"],
    ["Tape", null, null, 0, "Supply", "rolls"],
    ["Item name", "Asset tag", "Asset number", "Quantity", "Kind", "Stock unit"],
  ]), { labId: lab.id });
  const check = await run<ListCheck>("workbook.list.check", settings);
  expect(check.result.skipped.map((entry) => `${entry.row}: ${entry.message}`)).toEqual([
    "2: Asset tag cam-1 is already used by Older camera at Refusals.",
    "3: Asset number inv77 is already used by CAM-1 Older camera.",
    "5: Asset tag lens-1 is also on row 4. One tag is one asset.",
    "6: It has no item name.",
    "7: Its quantity is 0.",
    "8: It is a supply without a quantity. Enter how many there are; 0 is allowed.",
  ]);
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result).toMatchObject({ created: 2, skippedCount: 6 });
  expect((await records(lab.id)).find((row) => row.name === "Tape")).toMatchObject({ kind: "supply", tracking: "stock", quantity: 0, stock_unit: "rolls" });
});

test("a value that does not fit its field is kept in the notes in its own words, and said beforehand", async () => {
  const { lab } = await addLab(t, "Odd values");
  const gone = await mutate<{ person: { id: string; version: number } }>(t.db, t.admin, "person.create", { name: "Former Keeper" });
  await mutate(t.db, t.admin, "person.activate", { id: gone.person.id, expectedVersion: gone.person.version, active: false });
  const long = `Oscilloscope ${"with probes ".repeat(12)}`.trim();
  const { settings } = await read("odd.xlsx", await listBook([
    ["Item name", "Qty", "Assigned to", "Date bought", "Price", "IP address", "Remarks", "Colour"],
    [long, "a few", "Former Keeper", "around 2019", "USD 300", "lab network", "=1+1 stays text", "Blue"],
    ["Cable box", 2, "Unassigned", null, 12.5, null, null, null],
  ]), { labId: lab.id });
  const check = await run<ListCheck>("workbook.list.check", settings);
  expect(check.result.add).toBe(2);
  expect(check.result.newPeople).toEqual([]);
  expect(check.result.notices.map((entry) => entry.message)).toEqual([
    "The item name is longer than 120 characters. It is shortened, and kept whole in the notes.",
    "Qty “a few” is not a whole number, so it is recorded as 1. What the list says is kept in the notes.",
    "Assigned to “Former Keeper” is an inactive person, so nobody is put in charge. What the list says is kept in the notes.",
    "Date bought “around 2019” is not a full date. What the list says is kept in the notes.",
    "Price “USD 300” is not a price in MYR. What the list says is kept in the notes.",
    "IP address “lab network” is not an IP address. What the list says is kept in the notes.",
  ]);
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result).toMatchObject({ created: 2, peopleCreated: [] });
  const made = await records(lab.id);
  const scope = made.find((row) => row.name.startsWith("Oscilloscope"))!;
  expect(scope.name.length).toBeLessThanOrEqual(120);
  expect(scope).toMatchObject({ quantity: 1, person: null, bought: null, cost: null });
  expect(scope.notes.split("\n")).toEqual(["=1+1 stays text", `Item name: ${long}`, "Qty: a few", "Assigned to: Former Keeper", "Date bought: around 2019", "Price: USD 300", "IP address: lab network", "Colour: Blue"]);
  expect(made.find((row) => row.name === "Cable box")).toMatchObject({ tracking: "group", cost: 1250, person: null, notes: null });
});

test("the list's own Site column places each row, and a word may be told which site it means", async () => {
  const { lab } = await addLab(t, "North Hall");
  const book = await listBook([["Item", "Branch", "Room"], ["Projector A", "north hall", "Anywhere in the site"], ["Projector B", "NH", "Lobby"], ["Projector C", "South Hall", null], ["Projector D", null, null]]);
  const { settings } = await read("branches.xlsx", book);
  const first = await run<ListCheck>("workbook.list.check", settings);
  expect(first.result.sites).toEqual([{ word: "north hall", rows: 1, labId: lab.id }, { word: "NH", rows: 1, labId: null }, { word: "South Hall", rows: 1, labId: null }]);
  expect(first.result).toMatchObject({ newSites: ["NH", "South Hall"], add: 3 });
  expect(first.result.skipped).toEqual([{ row: 5, item: "Projector D", message: "It names no site." }]);

  const told = { ...settings, sites: { nh: lab.id } };
  const second = await run<ListCheck>("workbook.list.check", told);
  expect(second.result.newSites).toEqual(["South Hall"]);
  const done = await run<ListResult>("workbook.list.import", told);
  expect(done.result.sites.map((site) => site.name)).toEqual(["South Hall"]);
  const made = await records(lab.id);
  expect(made.find((row) => row.name === "Projector A")).toMatchObject({ whole_site: true, place: null });
  expect(made.find((row) => row.name === "Projector B")).toMatchObject({ place: "Lobby" });
});

test("a word that matches no product type can be given one, for every row that uses it", async () => {
  const { lab } = await addLab(t, "Typed");
  const laptop = (await t.owner.query("select id from ref_options where seed_key = 'product_type.computing.laptop'")).rows[0].id;
  const { settings } = await read("types.xlsx", await listBook([["Item", "Type"], ["Latitude 5420", "Lappy"], ["Latitude 7420", "lappy"]]), { labId: lab.id, types: { lappy: laptop } });
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result.created).toBe(2);
  expect((await records(lab.id)).map((row) => `${row.tag} ${row.type} ${row.notes}`)).toEqual([`${lab.code}-LP-001 Laptop null`, `${lab.code}-LP-002 Laptop null`]);
});

test("what the list says is never guessed at: an archived site, a room name used twice, a heading merged across the list", async () => {
  const { lab } = await addLab(t, "Ambiguous");
  const closed = await addLab(t, "Closed branch");
  await mutate(t.db, t.admin, "lab.archive", { id: closed.lab.id });
  for (const outer of ["North", "South"]) {
    const { place } = await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab.id, name: outer, typeId: null, parentId: null });
    await mutate(t.db, t.admin, "place.create", { labId: lab.id, name: "Shelf 1", typeId: null, parentId: place.id });
  }
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Sheet1");
  sheet.addRows([["Item", "Site", "Room", "Serial"], ["Fan", "Ambiguous", "shelf 1", "F-1"], ["Kettle", "Ambiguous", "North > Shelf 1", "K-1"], ["Heater", "closed branch", null, "H-1"], ["SECOND FLOOR", null, null, null], ["Lamp", "Ambiguous", "South", "L-1"]]);
  sheet.mergeCells("A5:D5");
  const { settings } = await read("rooms.xlsx", Buffer.from(await book.xlsx.writeBuffer()));
  const check = await run<ListCheck>("workbook.list.check", settings);
  expect(check.result.skipped.map((entry) => `${entry.row}: ${entry.message}`)).toEqual([
    "4: Closed branch is an archived site. Restore it under Settings, or choose another site for “closed branch”.",
    "5: It is one cell merged across the list, so it was read as a heading.",
  ]);
  expect(check.result.notices.map((entry) => entry.message)).toEqual(["Room “shelf 1” is the name of more than one room at Ambiguous, so none is chosen. What the list says is kept in the notes."]);
  expect(check.result).toMatchObject({ add: 3, newPlaces: [], newSites: [] });
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result).toMatchObject({ created: 3, skippedCount: 2, placesCreated: [] });
  const made = await records(lab.id);
  expect(made.find((row) => row.name === "Fan")).toMatchObject({ place: null, notes: "Room: shelf 1" });
  expect(made.find((row) => row.name === "Kettle")).toMatchObject({ place: "Shelf 1", inside: "North", notes: null });
});

test("a column taken for the site by mistake does not fill the program with sites", async () => {
  const { settings } = await read("serials.xlsx", await listBook([["Item", "Site"], ...Array.from({ length: 51 }, (_, index) => ["Chair", `SN-${index}`])]));
  const check = await run("workbook.list.check", settings);
  expect(check.job).toMatchObject({ status: "failed", error: "The Site column holds 51 different names that are not sites here. Check that it is the right column." });
  // The same guard holds if the import is asked for without the check.
  const done = await run("workbook.list.import", settings);
  expect(done.job.status).toBe("failed");
  expect(await siteNamed("SN-0")).toBeUndefined();
});

test("a matching that cannot work is refused before anything starts", async () => {
  const { lab } = await addLab(t, "Settings");
  const { settings, fileId } = await read("s.xlsx", await listBook([["Item", "Price", "Other"], ["A", 1, "x"]]), { labId: lab.id });
  const refused = async (changed: Partial<ListSettings> | Record<string, unknown>, kind = "workbook.list.check") => (await failure(mutate(t.db, t.admin, "job.start", { kind, payload: { ...settings, ...changed } }))).issues[0];
  expect(await refused({ columns: { 1: "name", 3: "name" } })).toMatchObject({ path: "columns", message: "Two columns are set to Item name. Choose one." });
  expect(await refused({ columns: { 2: "cost" } })).toMatchObject({ path: "columns", message: "Say which column holds the item name." });
  expect(await refused({ columns: { 1: "wrong" } })).toMatchObject({ path: "columns" });
  expect(await refused({ labId: null })).toMatchObject({ path: "labId", message: "Choose the site these belong to, or name a new one." });
  expect(await refused({ labId: null, newSite: "settings" })).toMatchObject({ path: "newSite", message: "There is already a site called Settings. Choose it from the list." });
  expect(await refused({ currency: "ringgit" })).toMatchObject({ path: "currency" });
  expect(await refused({ fileId: "nothing" }, "workbook.list.import")).toMatchObject({ path: "fileId" });
  expect(await refused({ sites: { x: "not-an-id" } })).toMatchObject({ path: "sites" });
  // A tab or headings row the file does not have ends the work with words, not a fault.
  const wrong = await run("workbook.list.check", { ...settings, fileId, tab: "Nowhere" });
  expect(wrong.job).toMatchObject({ status: "failed", error: "This file has no tab called Nowhere. Read the file again." });
});

test("an import interrupted and picked up again repeats no row", async () => {
  const { lab } = await addLab(t, "Interrupted");
  const rows = Array.from({ length: 45 }, (_, index) => [`Stool ${index + 1}`]);
  const { settings } = await read("stools.xlsx", await listBook([["Item name"], ...rows]), { labId: lab.id });
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result.created).toBe(45);
  // As if the computer had stopped with only the first 20 rows remembered.
  const state = (await t.owner.query("select state from jobs where id = $1", [done.job.id])).rows[0].state;
  await t.owner.query("update jobs set status = 'running', heartbeat_at = now() - interval '10 minutes', result = null, finished_at = null, state = $2 where id = $1", [done.job.id, JSON.stringify({ ...state, next: 20, created: 20, units: 20 })]);
  await kick(t.db);
  const again = await getJob(t.db, t.admin, done.job.id);
  expect(again.result).toMatchObject({ created: 45, units: 45, skippedCount: 0 });
  expect(await records(lab.id)).toHaveLength(45);
});

test("undo removes what the import added, keeps what has been used since, and leaves the way clear to import again", async () => {
  const { lab } = await addLab(t, "Undone");
  const { settings } = await read("undo.xlsx", await listBook([["Item", "Tag", "Room"], ["Heat gun", "U-1", "Bay 1"], ["Label printer", "U-2", "Bay 1"], ["Vice", "U-3", "Bay 1"], ["Glue", "U-4", null]]), { labId: lab.id });
  const done = await run<ListResult>("workbook.list.import", settings);
  expect(done.result.created).toBe(4);
  const item = async (tag: string) => (await t.owner.query("select id, version from items where tag = $1", [tag])).rows[0];
  await mutate(t.db, t.admin, "item.update", { id: (await item("U-1")).id, expectedVersion: (await item("U-1")).version, name: "Heat gun", tag: "U-1", notes: "Checked by hand" });
  await mutate(t.db, t.admin, "checkout.create", { itemId: (await item("U-2")).id, quantity: 1, recipientKind: "person", recipientName: "Visitor", conditionReason: "Looks fine" });

  const undone = await run<ListUndoResult>("workbook.list.undo", { jobId: done.job.id });
  expect(undone.job.error).toBeNull();
  expect(undone.result).toMatchObject({ removed: 2, gone: 0, keptCount: 2 });
  expect(undone.result.kept).toEqual([
    { item: "U-1 Heat gun", reason: "It has been changed since it was imported." },
    { item: "U-2 Label printer", reason: "It has loans recorded." },
  ]);
  expect((await records(lab.id)).map((row) => row.tag).sort()).toEqual(["U-1", "U-2"]);
  expect((await run<ListUndoResult>("workbook.list.undo", { jobId: done.job.id })).result).toMatchObject({ removed: 0, gone: 2, keptCount: 2 });
  expect((await run<ListResult>("workbook.list.import", settings)).result).toMatchObject({ created: 2, skippedCount: 2 });

  expect((await failure(mutate(t.db, t.admin, "job.start", { kind: "workbook.list.undo", payload: { jobId: undone.job.id } }))).message).toBe("Choose an import of a list.");
});

test("AssetFlow's own workbook can add the site it names, so it can be imported before any site exists", async () => {
  const book = await listBook([["Site", "Item", "Quantity", "Condition"], ["Brand New Hall", "Ladder", 2, "Working"]], "2026-12-04");
  const fileId = await send("weekly.xlsx", book);
  const { result } = await run<WorkbookPreview>("workbook.read", { fileId });
  expect(result.rooms).toEqual([{ room: "Brand New Hall", items: 1, suggestedLabId: null }]);
  const done = await run<ImportResult>("workbook.import", { fileId, rooms: { "Brand New Hall": "new" }, weeks: { "2026-12-04": "2026-12-04" }, raise: true });
  expect(done.job.error).toBeNull();
  expect(done.result).toMatchObject({ created: 1, recorded: 1, sites: [{ name: "Brand New Hall" }] });
  expect((await records(await siteNamed("Brand New Hall"))).map((row) => row.name)).toEqual(["Ladder"]);
  // The name is taken now: it is the site to choose, not a second one.
  expect((await failure(mutate(t.db, t.admin, "job.start", { kind: "workbook.import", payload: { fileId, rooms: { "Brand New Hall": "new" }, weeks: {} } }))).issues[0]).toMatchObject({ path: "rooms", message: "There is already a site called Brand New Hall. Choose it from the list." });
});

test("only .xlsx and .csv files are taken, with what to do about an older one", async () => {
  const say = "Choose an Excel workbook (.xlsx) or a .csv file. Save an older .xls file as .xlsx first.";
  expect((await failure(storeFile(t.db, t.admin, { name: "old.xls", bytes: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), purpose: "import" }))).message).toBe(say);
  expect((await failure(storeFile(t.db, t.admin, { name: "picture.csv", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), purpose: "import" }))).message).toBe(say);
  expect((await failure(storeFile(t.db, t.admin, { name: "list.csv", bytes: Buffer.from("a,b"), purpose: "item" }))).message).toMatch(/^Attach a photo/);
});

test("a row without a tag is not given the tag a later row brings", async () => {
  const { lab } = await addLab(t, "Own tags");
  const { settings } = await read("tags.xlsx", await listBook([["Item name", "Asset tag", "Quantity"], ["Lamp", null, 1], ["Desk", `${lab.code}-E-001`, 1], ["Bench", null, 1]]), { labId: lab.id });
  const { result: check } = await run<ListCheck>("workbook.list.check", settings);
  expect(check).toMatchObject({ add: 3, skippedCount: 0 });
  expect(check.sample.map((row) => row.name)).toEqual(["Lamp", "Desk", "Bench"]);
  const { result } = await run<ListResult>("workbook.list.import", settings);
  expect(result).toMatchObject({ created: 3, skippedCount: 0 });
  expect((await records(lab.id)).map((row) => `${row.name} ${row.tag}`).sort()).toEqual([`Bench ${lab.code}-E-003`, `Desk ${lab.code}-E-001`, `Lamp ${lab.code}-E-002`]);
});

test("the review says when the dates of the whole list do not bear out how they are read", async () => {
  const { lab } = await addLab(t, "Dates");
  const doubt = async (dates: string[], order: "dmy" | "mdy" = "dmy") => {
    const { settings } = await read("dates.xlsx", await listBook([["Item name", "Purchase date"], ...dates.map((date, index) => [`Thing ${index}`, date])]), { labId: lab.id, dates: order });
    return (await run<ListCheck>("workbook.list.check", settings)).result.dateDoubt;
  };
  // Far below the rows the matching screen sees.
  const late = [...Array.from({ length: 40 }, () => "03/04/2024"), "03/14/2024"];
  expect(await doubt(late)).toBe("other");
  expect(await doubt(late, "mdy")).toBeNull();
  expect(await doubt(["03/04/2024"])).toBe("unsure");
  expect(await doubt(["2024-04-03"])).toBeNull();
  expect(await doubt(["2024-04-03"], "mdy")).toBeNull();
});
