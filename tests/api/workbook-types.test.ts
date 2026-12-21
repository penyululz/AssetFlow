/**
 * Which product type an imported item is given: the equipment type when it names one, the labs' own words for one
 * type, or the item's exact name when the type word covers several. Nothing is guessed from part of a name.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { storeFile } from "@/lib/server/files";
import "@/lib/server/job-kinds";
import { getJob, kick, type Job } from "@/lib/server/jobs";
import type { ImportResult, WorkbookPreview } from "@/lib/server/workbooks/workbook-import";
import { loadLists, productTypeOf } from "@/lib/server/workbooks/workbook-map";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_wbtypes");
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the rule", () => {
  test("type word first, then the labs' words for one type, then the item's exact name; otherwise none", async () => {
    const lists = await loadLists(t.db);
    const of = (type: string | null, name: string | null) => {
      const found = productTypeOf(type, lists, name);
      return found ? `${found.choice.label} by ${found.by}` : null;
    };
    expect(of("Monitor", "Dell monitor")).toBe("Monitor by type");
    expect(of("PC / desktop", "CAD1 desktop")).toBe("Desktop computer by type");
    expect(of("Desktop PC", null)).toBe("Desktop computer by type");
    expect(of("notebook", "Old laptop")).toBe("Laptop by type");
    expect(of("Switch", "Core switch")).toBe("Network switch by type");
    // A group word: the item's exact name decides.
    expect(of("Network device", "Router")).toBe("Router by name");
    expect(of("Cable", "HDMI cable")).toBe("HDMI cable by name");
    expect(of(null, "Multimeter")).toBe("Multimeter by name");
    // The type word wins over the name when both name a type.
    expect(of("Monitor", "Router")).toBe("Monitor by type");
    // Part of a name is not enough, and an unknown word matches nothing.
    expect(of("Network device", "TP-Link TL-SG105E switch")).toBeNull();
    expect(of("Hand tool", "Computer repair screwdriver set")).toBeNull();
    expect(of("Not a real type", "Mystery device")).toBeNull();
    expect(of(null, null)).toBeNull();
  });

  test("an archived product type is never given, by its label, by the labs' words or by an item's name", async () => {
    const archive = async (seedKey: string) => {
      const row = (await t.owner.query("select id from ref_options where seed_key = $1", [seedKey])).rows[0];
      await mutate(t.db, t.admin, "ref.archive", { id: row.id });
      return row.id as string;
    };
    const router = await archive("product_type.networking.router");
    const desktop = await archive("product_type.computing.desktop_computer");
    const lists = await loadLists(t.db);
    expect(productTypeOf("Network device", lists, "Router")).toBeNull();
    expect(productTypeOf("PC / desktop", lists, "CAD1 desktop")).toBeNull();
    expect(productTypeOf("Router", lists, null)).toBeNull();
    for (const id of [router, desktop]) await mutate(t.db, t.admin, "ref.restore", { id });
  });
});

/** A register laid out like the labs' own workbooks (row 5 headings, an Equipment type column), without weekly tabs. */
async function registerOnly(rows: [type: string, item: string, quantity: number][]) {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("START HERE").addRow(["Reusable Weekly Laboratory Report"]);
  const register = book.addWorksheet("ITEM REGISTER");
  register.getRow(5).values = ["Item ID", "Room", "Equipment type", "Equipment / item", "Baseline quantity", "Brand / model", "Asset / unit ID(s)", "Serial number(s)", "Station / storage", "Date added", "Active", "Register notes"];
  rows.forEach(([type, item, quantity], index) => (register.getRow(6 + index).values = [`ITM-${index + 1}`, "C7-3-C", type, item, quantity, null, null, null, null, null, "Yes"]));
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function runJob<R>(kind: string, payload: unknown): Promise<{ job: Job; result: R }> {
  const { job } = await mutate<{ job: Job }>(t.db, t.admin, "job.start", { kind, payload });
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  return { job: done, result: done.result as R };
}

test("importing a register like the C7-3-C workbook gives desktops, routers and the rest the type and tag prefix they should have", async () => {
  const { lab } = await addLab(t, "C7-3-C");
  const bytes = await registerOnly([
    ["PC / desktop", "Old desktop computer", 7],
    ["Laptop", "Acer Aspire V5-431 laptop", 1],
    ["Network device", "Router", 2],
    ["Network device", "TP-Link TL-SG105E switch", 1],
    ["Test instrument", "Multimeter", 5],
    ["Cable", "HDMI cable", 5],
    ["Hand tool", "Computer repair screwdriver set", 5],
  ]);
  const fileId = (await storeFile(t.db, t.admin, { name: "C7-3-C register.xlsx", bytes, purpose: "import" })).id;

  const read = await runJob<WorkbookPreview>("workbook.read", { fileId });
  const shown = Object.fromEntries(read.result.items.map((item) => [item.item, `${item.productType ?? "-"} / ${item.productTypeBy ?? "-"}`]));
  expect(shown).toEqual({
    "Old desktop computer": "Desktop computer / type",
    "Acer Aspire V5-431 laptop": "Laptop / type",
    Router: "Router / name",
    "TP-Link TL-SG105E switch": "- / -",
    Multimeter: "Multimeter / name",
    "HDMI cable": "HDMI cable / name",
    "Computer repair screwdriver set": "- / -",
  });

  const imported = await runJob<ImportResult>("workbook.import", { fileId, rooms: { "C7-3-C": lab.id }, weeks: {}, raise: true });
  expect(imported.result).toMatchObject({ created: 7, skipped: [] });
  const made = Object.fromEntries(
    (await t.owner.query("select n.name, i.tag, pt.label as type from items i join item_names n on n.id = i.name_id left join ref_options pt on pt.id = i.product_type_id where i.lab_id = $1", [lab.id])).rows.map((row) => [row.name, `${row.tag} ${row.type ?? "-"}`]),
  );
  // Records are made in the order of their names, so the kind-letter numbers follow that order.
  expect(made).toEqual({
    "Old desktop computer": `${lab.code}-PC-001 Desktop computer`,
    "Acer Aspire V5-431 laptop": `${lab.code}-LP-001 Laptop`,
    Router: `${lab.code}-RTR-001 Router`,
    Multimeter: `${lab.code}-MM-001 Multimeter`,
    "Computer repair screwdriver set": `${lab.code}-E-001 -`,
    "HDMI cable": `${lab.code}-E-002 HDMI cable`, // a type without a prefix keeps the kind letter
    "TP-Link TL-SG105E switch": `${lab.code}-E-003 -`,
  });
});
