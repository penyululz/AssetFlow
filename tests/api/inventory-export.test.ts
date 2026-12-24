/**
 * The asset list as a file, and the filters behind Home's attention links: a link shows exactly what it counted.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { ListCheck, ListResult } from "@/lib/domain/asset-list";
import { EXPORT_COLUMNS, exportInventory } from "@/lib/server/assets/inventory-export";
import { inventoryQuery } from "@/lib/server/assets/inventory-query";
import { allItems, listInventory } from "@/lib/server/assets/inventory";
import { storeFile } from "@/lib/server/files";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import { listCheckouts } from "@/lib/server/movements/checkouts";
import { attention } from "@/lib/server/reports/attention";
import type { WorkbookPreview } from "@/lib/server/workbooks/workbook-import";
import { takeSuggestions } from "../helpers/lists";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let dir: string;
let lab: { id: string; code: string; name: string };
type Made = { item: { id: string; tag: string; version: number } };
const create = (payload: Record<string, unknown>) => mutate<Made>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", ...payload });

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_invexport");
  lab = (await addLab(t, "Main office")).lab;
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

const query = (text: string) => inventoryQuery(new URLSearchParams(text));
const csv = async (text = "") => (await exportInventory(t.db, t.admin, query(text), "csv")).toString("utf8");
/** The cells of a .csv file written by AssetFlow: every value is quoted. */
const cells = (line: string) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((found) => found[1]!.replaceAll('""', '"'));
const table = async (text = "") => {
  const [head, ...lines] = (await csv(text)).replace(/^\ufeff/, "").trimEnd().split("\r\n");
  const headings = cells(head!);
  return lines.map((line) => Object.fromEntries(cells(line).map((value, index) => [headings[index]!, value])));
};

test("the file says about each asset what its record says, with people's words never run as a formula", async () => {
  const place = await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab.id, name: "Store", typeId: null, parentId: null });
  const shelf = await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab.id, name: "Shelf 2", typeId: null, parentId: place.place.id });
  const person = await mutate<{ person: { id: string } }>(t.db, t.admin, "person.create", { name: "Aisha Rahman" });
  const type = (await t.owner.query("select id, parent_id from ref_options where seed_key = 'product_type.computing.laptop'")).rows[0];
  const field = await mutate<{ field: { id: string } }>(t.db, t.admin, "customField.create", { scopeId: type.id, label: "Encrypted", kind: "yes_no" });
  const laptop = await create({
    name: 'Laptop 14" "blue"', tag: "LT-1", brand: "Lenovo", model: "=HYPERLINK(1)", serial: "S-1", assetNumber: "HQ 1", purchaseDate: "2024-03-14", placeId: shelf.place.id, location: "Row A", personId: person.person.id,
    productTypeId: type.id, notes: "First line\nSecond line", ipAddress: "10.0.0.5", custom: { [field.field.id]: "yes" },
  });
  await mutate(t.db, t.admin, "item.acquisition", { id: laptop.item.id, expectedVersion: laptop.item.version, purchase: { supplier: "Mekar Tools", unitCost: "3299.00", currency: "MYR" }, warranty: { end: "2027-03-14" } });
  await mutate(t.db, t.admin, "checkout.create", { itemId: laptop.item.id, quantity: 1, recipientKind: "person", recipientName: "Ben Ong", dueDate: "2030-01-01", conditionReason: "Fine" });
  await create({ name: "Folding chair", tracking: "group", quantity: 24, placeId: "site" });
  await mutate(t.db, t.admin, "item.create", { labId: lab.id, kind: "supply", name: "Printer paper", quantity: 12, stockUnit: "reams" });

  const rows = await table("sort=name");
  expect(rows.map((row) => row["Item name"])).toEqual(["Folding chair", 'Laptop 14" "blue"', "Printer paper"]);
  expect(rows[1]).toEqual({
    "Asset tag": "LT-1", "Item name": 'Laptop 14" "blue"', Kind: "Equipment", "Product type": "Laptop", Brand: "Lenovo", Model: "'=HYPERLINK(1)", "Serial number": "S-1", "Asset number": "HQ 1", Quantity: "1", Unit: "",
    Site: "Main office", "Room or storage": "Store › Shelf 2", "Spot in the room": "Row A", "Person in charge": "Aisha Rahman", "Purchase date": "2024-03-14", "Price of one": "3299.00", Currency: "MYR", Supplier: "Mekar Tools",
    "Warranty end": "2027-03-14", "IP address": "10.0.0.5", Notes: "First line\nSecond line", "Out of use": "", Condition: "", Availability: "In Use", "Lent to": "Ben Ong", "Last verified": "", Encrypted: "Yes",
  });
  expect(rows[0]).toMatchObject({ Quantity: "24", "Room or storage": "Anywhere in the site", Availability: "Not checked yet", "Lent to": "" });
  expect(rows[2]).toMatchObject({ Kind: "Supply", Quantity: "12", Unit: "reams", Availability: "", Condition: "" });
});

test("the Excel file has the same rows, with dates and numbers that Excel can sort and add up", async () => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await exportInventory(t.db, t.admin, query("sort=name"), "xlsx")) as never);
  const sheet = book.worksheets[0]!;
  expect(sheet.name).toBe("Assets");
  const headings = (sheet.getRow(1).values as string[]).slice(1);
  expect(headings.slice(0, EXPORT_COLUMNS.length)).toEqual(EXPORT_COLUMNS.map((column) => column.header));
  const at = (heading: string) => sheet.getRow(3).getCell(headings.indexOf(heading) + 1).value;
  expect(sheet.rowCount).toBe(4);
  expect(at("Purchase date")).toEqual(new Date("2024-03-14T00:00:00Z"));
  expect(at("Price of one")).toBe(3299);
  expect(at("Quantity")).toBe(1);
  expect(at("Model")).toBe("'=HYPERLINK(1)");
});

test("it holds what the filters show and nothing else, and all of it rather than one page", async () => {
  expect((await table("kind=supply")).map((row) => row["Item name"])).toEqual(["Printer paper"]);
  expect((await table("q=folding")).map((row) => row["Item name"])).toEqual(["Folding chair"]);
  expect(await table("q=nothing-like-this")).toEqual([]);
  const other = (await addLab(t, "Annex")).lab;
  await mutate(t.db, t.admin, "item.batchCreate", { labId: other.id, kind: "tool", name: "Clamp", rows: Array.from({ length: 100 }, () => ({})) }).catch(() => undefined);
  for (let n = (await listInventory(t.db, t.admin, { labId: other.id })).total; n < 130; n++) await create({ labId: other.id, name: `Clamp ${n}`, kind: "tool" });
  expect(await table(`lab=${other.id}`)).toHaveLength(130);
  const gone = await create({ name: "Broken kettle" });
  await mutate(t.db, t.admin, "item.archive", { id: gone.item.id });
  expect(await table("q=kettle")).toEqual([]);
  expect(await table("q=kettle&archived=1")).toMatchObject([{ "Item name": "Broken kettle", "Out of use": "Archived" }]);
});

async function run<R>(kind: string, payload: unknown): Promise<R> {
  const { job } = await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind, payload });
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  expect(done.error).toBeNull();
  return done.result as R;
}

test("a downloaded list can be imported as it is: the same assets, with nothing worked out by AssetFlow left in their notes", async () => {
  const from = (await addLab(t, "Leaving")).lab;
  const room = await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: from.id, name: "Bay 4", typeId: null, parentId: null });
  const saw = await create({ labId: from.id, kind: "tool", name: "Mitre saw", tag: "RT-1", serial: "MS-9", brand: "Bosch", notes: "Blade changed\nGuard fitted", placeId: room.place.id, purchaseDate: "2025-02-03" });
  await mutate(t.db, t.admin, "item.acquisition", { id: saw.item.id, expectedVersion: saw.item.version, purchase: { supplier: "ToolHub", unitCost: "1250.50", currency: "SGD" } });
  await create({ labId: from.id, name: "Sandbag", tag: "RT-2", tracking: "group", quantity: 6 });
  for (const format of ["csv", "xlsx"] as const) {
    const before = await table(`lab=${from.id}&sort=tag`);
    const bytes = await exportInventory(t.db, t.admin, query(`lab=${from.id}&sort=tag`), format);
    for (const { id } of (await listInventory(t.db, t.admin, { labId: from.id })).items) {
      await mutate(t.db, t.admin, "item.archive", { id });
      await mutate(t.db, t.admin, "item.delete", { id });
    }
    const fileId = (await storeFile(t.db, t.admin, { name: `assets.${format}`, bytes, purpose: "import" })).id;
    const preview = await run<WorkbookPreview>("workbook.read", { fileId });
    const settings = takeSuggestions(fileId, preview.list![0]!);
    const check = await run<ListCheck>("workbook.list.check", settings);
    expect(check).toMatchObject({ add: 2, skippedCount: 0, noticeCount: 0, newSites: [], newPlaces: [], newPeople: [] });
    expect((await run<ListResult>("workbook.list.import", settings)).created).toBe(2);
    const after = await table(`lab=${from.id}&sort=tag`);
    // What was known about its condition is said in the notes. A notes cell of a workbook is one line when read back.
    expect(after.map(({ Notes: _notes, ...row }) => row)).toEqual(before.map(({ Notes: _notes, ...row }) => row));
    expect(after[1]!.Notes).toBe("");
    expect(after[0]!.Notes).toBe("Blade changed Guard fitted");
  }
});

test("Home's links open the assets and loans they count", async () => {
  const site = (await addLab(t, "Counted")).lab;
  const broken = await create({ labId: site.id, name: "Broken scope" });
  const moved = await create({ labId: site.id, name: "Counted stools", tracking: "group", quantity: 4 });
  const fine = await create({ labId: site.id, name: "Fine scope" });
  const condition = async (key: string) => (await t.owner.query("select id from ref_options where seed_key = $1", [key])).rows[0].id;
  const assess = (itemId: string, quantity: number, key: string) => condition(key).then((functionalConditionId) => mutate(t.db, t.admin, "assessment.create", { itemId, groups: [{ quantity, functionalConditionId }] }));
  await assess(broken.item.id, 1, "functional_condition.not_working");
  await assess(moved.item.id, 4, "functional_condition.working");
  await assess(fine.item.id, 1, "functional_condition.working");
  const now = (await listInventory(t.db, t.admin, { labId: site.id, q: "stools" })).items[0]!;
  await mutate(t.db, t.admin, "item.update", { id: now.id, expectedVersion: now.version, name: now.name, tag: now.tag, quantity: 5 });
  const lend = async (id: string, dueDate: string | null) => mutate(t.db, t.admin, "checkout.create", { itemId: id, quantity: 1, recipientKind: "person", recipientName: "Visitor", dueDate, conditionReason: "Known" });
  await lend(fine.item.id, "2030-01-01");
  await lend(now.id, "2030-01-01");
  await t.owner.query("update checkouts set due_date = current_date - 3 where item_id = $1", [fine.item.id]);

  const lines = new Map((await attention(t.db, t.admin)).map((line) => [line.key, line]));
  const shown = async (key: string) => {
    const line = lines.get(key)!;
    const url = new URL(line.href, "http://localhost");
    const page = await listInventory(t.db, t.admin, inventoryQuery(url.searchParams));
    expect(page.total).toBe(line.count);
    return page.items.map((item) => item.name);
  };
  expect(await shown("not_working")).toEqual(["Broken scope"]);
  expect(await shown("pool_changed")).toEqual(["Counted stools"]);

  const loans = lines.get("checkouts_overdue")!;
  expect(loans).toMatchObject({ count: 1, href: "/checkouts?overdue=1" });
  expect((await listCheckouts(t.db, t.admin, { overdue: true })).map((entry) => entry.itemName)).toEqual(["Fine scope"]);
});

test("a list too long for one file is refused with what to do about it, never cut short", async () => {
  await expect(allItems(t.db, query("kind=tool"), 5)).rejects.toMatchObject({ code: "VALIDATION", issues: [{ message: expect.stringMatching(/^This list has more than 5 assets\. Choose a site or a filter/) }] });
  expect((await allItems(t.db, query("kind=supply"), 1)).map((item) => item.name)).toEqual(["Printer paper"]);
});

test("a filter word that is not one of the choices is ignored, as every other filter does", () => {
  expect(query("state=everything")).toMatchObject({ state: undefined });
  expect(query("state=not_working")).toMatchObject({ state: "not_working" });
});
