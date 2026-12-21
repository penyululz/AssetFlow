/**
 * Rewrites a weekly-report workbook (the older layout, or one already in this layout) into the workbook
 * AssetFlow makes: the same register and week, in the template's columns, with its drop-down lists.
 * The original file is only read.
 *
 *   npx tsx scripts/convert-workbook.ts <workbook.xlsx> <output.xlsx>
 *
 * Fault and action words are replaced by the matching choice from the lists where there is one; where there
 * is none they are kept as written, and the import says what it will do with them.
 */
import ExcelJS from "exceljs";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../lib/db/seed/reference.json";
import { readWorkbook } from "../lib/server/workbooks/workbook";
import { mapRow, productTypeOf, type Lists } from "../lib/server/workbooks/workbook-map";
import { buildWorkbook, REGISTER_COLUMNS, WEEK_COLUMNS } from "../lib/server/workbooks/workbook-template";

const [source, output] = process.argv.slice(2);
if (!source || !output) throw new Error("Usage: convert-workbook <workbook.xlsx> <output.xlsx>");
const field = (key: string) => manifest.assessmentFields.find((entry) => entry.key === key)!.options.map((option) => ({ id: option.key, seedKey: option.key, label: option.label }));
const lists: Lists = {
  issueTypes: field("issue_types"), actions: field("required_actions"), priorities: field("priority"),
  productTypes: manifest.productGroups.flatMap((group) => group.categories.flatMap((category) => category.types.map((type) => ({ id: type.key, seedKey: type.key, label: type.label })))),
};
const AVAILABILITY: Record<string, string> = { present: "Available", missing: "Missing", loaned: "Loaned", under_repair: "Under repair" };
const CONDITION: Record<string, string> = { working: "Working", needs_repair: "Needs repair", not_working: "Not working", incomplete: "Incomplete", not_tested: "Not tested" };
const day = (date: string | null) => (date ? new Date(`${date}T00:00:00Z`) : null);

const read = await readWorkbook(readFileSync(source));
const first = read.weeks[0];
const week = first?.weekEnding ?? first?.nameDate ?? first?.statedDate;
if (!week) throw new Error("The workbook has no weekly tab with a date.");

const book = new ExcelJS.Workbook();
await book.xlsx.load((await buildWorkbook({
  week, labs: read.rooms, productTypes: lists.productTypes.map((one) => one.label), issueTypes: lists.issueTypes.map((one) => one.label),
  actions: lists.actions.map((one) => one.label), priorities: lists.priorities.map((one) => one.label), people: [], assets: [],
})) as unknown as ArrayBuffer);

const register = book.getWorksheet("Asset_Register")!;
const at = (columns: string[], name: string) => columns.indexOf(name) + 1;
read.register.forEach((row, index) => {
  const line = register.getRow(2 + index);
  const set = (name: string, value: ExcelJS.CellValue) => (line.getCell(at(REGISTER_COLUMNS, name)).value = value);
  set("Site", row.room);
  set("Item", row.item);
  set("Asset ID", row.assetId);
  set("Kind", row.kind === "tool" ? "Tool" : "Equipment");
  // A type from the list where the workbook's word (or the item's exact name) gives one; otherwise the workbook's own word, for a person to replace.
  set("Product type", productTypeOf(row.type, lists, row.item)?.choice.label ?? row.type);
  set("Brand / model", row.model);
  set("Serial number", row.serial);
  set("Quantity", row.baseline);
  set("Location", row.location);
  set("At this site since", day(row.since));
  set("Active", row.active ? "Yes" : "No");
  set("Notes", [row.unitText ? `Unit IDs: ${row.unitText}.` : null, row.notes].filter(Boolean).join(" ") || null);
});

const sheet = book.getWorksheet(`WEEK ${week}`)!;
sheet.getCell("B2").value = first!.preparedBy;
first!.rows.forEach((row, index) => {
  const mapped = mapRow(row, lists);
  const line = sheet.getRow(5 + index);
  const set = (name: string, value: ExcelJS.CellValue) => (line.getCell(at(WEEK_COLUMNS, name)).value = value);
  set("Site", row.room);
  set("Item", row.item);
  set("Asset ID", row.assetId);
  set("Quantity", row.quantity);
  set("Availability", AVAILABILITY[row.presence] ?? null);
  set("Condition", row.presence === "missing" ? "Missing" : (CONDITION[row.condition] ?? null));
  set("Date checked", day(row.dateChecked));
  set("Issue type", mapped.issueType && !mapped.unknownFault ? mapped.issueType.label : row.fault);
  set("Action needed", mapped.action?.label ?? row.action);
  set("Priority", row.priority);
  set("Owner", row.owner);
  set("Due date", day(row.targetDate));
  set("Status", row.status);
  // What the workbook said in its own words is kept beside the choice it became.
  const said = [row.remarks, mapped.issueType && !mapped.unknownFault && row.fault && row.fault.toLowerCase() !== mapped.issueType.label.toLowerCase() ? `Fault as written: ${row.fault}.` : null, mapped.action && row.action && row.action.toLowerCase() !== mapped.action.label.toLowerCase() ? `Action as written: ${row.action}.` : null].filter(Boolean).join(" ");
  set("Remarks", said || null);
  line.alignment = { vertical: "top", wrapText: true };
});

mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
await book.xlsx.writeFile(output);
console.log(`Written: ${path.resolve(output)}  (${read.register.length} register rows, ${first!.rows.length} week rows, week ending ${week}; ${read.problems.length} problems reading the original)`);
