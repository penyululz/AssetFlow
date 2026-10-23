/**
 * The workbook AssetFlow makes for recording a lab's assets and a week's check away from the system,
 * to be imported afterwards (workbook.ts reads it; workbook-import.ts records it).
 *
 * Its columns are the system's own fields and its drop-downs are the system's own lists as they are now,
 * renamed and added choices included, so what is typed into it arrives as records and not as remarks:
 *
 *   Asset_Register   one row per record: the lab, the item, its asset ID, kind, product type, model, serial
 *                    number, quantity, where it is kept. Asset ID may be left empty for something new: the
 *                    lab's next ID is then given on import, and can be changed on the record afterwards.
 *   WEEK <Friday>    one row per result: quantity, availability, condition, the day it was checked, and,
 *                    where something is wrong, the issue type, the action needed, its priority, owner and
 *                    due date. Those become an issue and a work order.
 *   Template         the same, blank, to copy for the next week.
 *   Lists            the choices behind the drop-downs.
 *
 * For a lab, the register and the week are filled in with what the lab has, each with its asset ID, so the
 * person checking only chooses a condition.
 */
import ExcelJS from "exceljs";
import { sql } from "drizzle-orm";
import { isDate, isFriday } from "@/lib/domain/weeks";
import { visibleLabs } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound, validation } from "./errors";
import { loadLists } from "./workbook-map";

export type TemplateAsset = {
  lab: string; item: string; tag: string; kind: string; type: string | null; model: string | null; serial: string | null; quantity: number; location: string | null; since: string | null;
  /** The specification and note columns. Filled only in an export of a report that recorded them. */
  cpu?: string | null; ram?: string | null; storage?: string | null; os?: string | null; ipAddress?: string | null; teachingUse?: string | null; notes?: string | null;
};
export type TemplateData = {
  week: string;
  labs: string[];
  productTypes: string[];
  issueTypes: string[];
  actions: string[];
  priorities: string[];
  people: string[];
  assets: TemplateAsset[];
};

export const REGISTER_COLUMNS = ["Lab", "Item", "Asset ID", "Kind", "Product type", "Brand / model", "Serial number", "Quantity", "Location", "In lab since", "Active", "CPU", "RAM", "Storage", "Operating system", "IP address", "Teaching use", "Notes"];
export const WEEK_COLUMNS = ["Lab", "Item", "Asset ID", "Quantity", "Availability", "Condition", "Date checked", "Issue type", "Action needed", "Priority", "Owner", "Due date", "Status", "Remarks"];
const CONDITIONS = ["Working", "Needs repair", "Not working", "Not tested", "Incomplete", "Missing"];
const AVAILABILITY = ["Available", "Missing", "Loaned", "Under repair"];
const STATUSES = ["Open", "In progress", "Waiting", "Resolved"];
/** The most assets one workbook lists: what the import reads from one tab, with room left to add rows. */
export const MOST_ASSETS = 4000;
const INK = "FF1F2A37";

const columnLetter = (index: number) => String.fromCharCode(64 + index);

export async function buildWorkbook(data: TemplateData): Promise<Buffer> {
  // Lists, number checks and lines reach past the last asset listed, so rows added below still have them.
  const ROWS = Math.max(400, data.assets.length + 200);
  const book = new ExcelJS.Workbook();
  book.creator = "AssetFlow";
  const nextWeek = new Date(new Date(`${data.week}T00:00:00Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10);

  // ---- how to use
  const guide = book.addWorksheet("How to use");
  guide.getColumn(1).width = 118;
  const lines: [string, boolean?][] = [
    ["AssetFlow workbook", true],
    ["Fill this in when you cannot use AssetFlow itself. An administrator then imports it (Import a workbook), and is shown everything that will be recorded before anything is saved."],
    [""],
    ["1. Asset_Register: what each lab has", true],
    ["One row for each record. Something you track one by one (a laptop, a server) has a row of its own with quantity 1. Things kept as a number (20 patch cables) share one row with their quantity."],
    ["Asset ID is the label on the asset. Leave it empty for something new: it is given the lab's next ID when the workbook is imported, and can be changed on its record afterwards. Never reuse an ID for a different asset."],
    ["Lab, Kind and Product type are chosen from their lists. Brand / model, Serial number, Location, the specifications and Notes go onto the record as they are."],
    [""],
    [`2. WEEK ${data.week}: this week's check`, true],
    ["One row for each thing you checked, with the same Lab, Item and Asset ID as in the register. Choose its Condition and enter the Date checked (day/month/year, within the week)."],
    ["If some of a quantity differ, use one row for each: 8 Working and 2 Not working are two rows with the same Item and Asset ID. A row with no Condition is not counted as working: it is left out and said."],
    ["Availability may be left empty, which means Available."],
    [""],
    ["3. When something is wrong", true],
    ["Issue type says what kind of problem it is: it raises an issue against the asset, for as many units as the row's Quantity. Leave it empty when nothing is wrong."],
    ["Action needed, Priority, Owner and Due date raise a work order for it. Owner is the name of a person who uses AssetFlow; any other name is kept in the work order's description."],
    ["A problem that is still open from an earlier week is not raised again: it keeps its first date. Put Resolved in Status when it has been dealt with; resolving it is then done in AssetFlow, where how it was checked is recorded."],
    ["Remarks are kept with the result, up to 320 characters for the row."],
    [""],
    ["4. Next week", true],
    [`Right-click the tab named Template, choose Move or Copy, tick Create a copy, and rename the copy WEEK ${nextWeek} (the Friday the week ends on, as year-month-day). Type the same Friday into its Week ending cell.`],
    [""],
    ["Do not rename the headings, the first word of the tabs, or the Lists tab, and do not merge cells in the tables: that is how the import recognises them."],
  ];
  lines.forEach(([text, bold], index) => {
    const cell = guide.getCell(index + 1, 1);
    cell.value = text;
    cell.alignment = { wrapText: true, vertical: "top" };
    cell.font = index === 0 ? { bold: true, size: 16 } : { bold: Boolean(bold), size: 11 };
  });

  // ---- lists (added last so it is the last tab, but its ranges are needed now)
  const lists: [string, string[]][] = [
    ["Lab", data.labs], ["Kind", ["Equipment", "Tool"]], ["Product type", data.productTypes], ["Availability", AVAILABILITY], ["Condition", CONDITIONS],
    ["Issue type", data.issueTypes], ["Action needed", data.actions], ["Priority", data.priorities], ["Owner", data.people], ["Status", STATUSES], ["Active", ["Yes", "No"]],
  ];
  const range = (name: string) => {
    const index = lists.findIndex(([title]) => title === name);
    const length = lists[index]![1].length;
    return length ? `Lists!$${columnLetter(index + 1)}$2:$${columnLetter(index + 1)}$${length + 1}` : null;
  };

  const head = (sheet: ExcelJS.Worksheet, rowNumber: number) => {
    const row = sheet.getRow(rowNumber);
    row.height = 32;
    row.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: INK } };
      cell.alignment = { vertical: "middle", wrapText: true };
    });
  };
  const choose = (sheet: ExcelJS.Worksheet, column: number, from: number, list: string, strict = true) => {
    const source = range(list);
    if (!source) return;
    for (let row = from; row < from + ROWS; row++) {
      sheet.getCell(row, column).dataValidation = { type: "list", allowBlank: true, formulae: [source], showErrorMessage: strict, errorStyle: strict ? "stop" : "information", errorTitle: "Choose from the list", error: `Choose one of the ${list} choices (see the Lists tab).` };
    }
  };
  const whole = (sheet: ExcelJS.Worksheet, column: number, from: number, least: number) => {
    for (let row = from; row < from + ROWS; row++) sheet.getCell(row, column).dataValidation = { type: "whole", operator: "greaterThanOrEqual", allowBlank: true, formulae: [least], showErrorMessage: true, errorTitle: "A whole number", error: `A whole number, ${least} or more.` };
  };
  const dates = (sheet: ExcelJS.Worksheet, column: number, from: number) => {
    for (let row = from; row < from + ROWS; row++) sheet.getCell(row, column).numFmt = "dd/mm/yyyy";
  };
  const lined = (sheet: ExcelJS.Worksheet, from: number, columns: number) => {
    for (let row = from; row < from + ROWS; row++) for (let column = 1; column <= columns; column++) sheet.getCell(row, column).border = { bottom: { style: "hair", color: { argb: "FFB8C0CC" } } };
  };
  const at = (columns: string[], name: string) => columns.indexOf(name) + 1;

  // ---- the register
  const register = book.addWorksheet("Asset_Register", { views: [{ state: "frozen", ySplit: 1, xSplit: 3 }] });
  register.columns = [16, 34, 18, 12, 24, 24, 20, 10, 20, 14, 9, 16, 12, 14, 18, 16, 20, 36].map((width) => ({ width }));
  register.getRow(1).values = REGISTER_COLUMNS;
  head(register, 1);
  choose(register, at(REGISTER_COLUMNS, "Lab"), 2, "Lab");
  choose(register, at(REGISTER_COLUMNS, "Kind"), 2, "Kind");
  choose(register, at(REGISTER_COLUMNS, "Product type"), 2, "Product type", false);
  choose(register, at(REGISTER_COLUMNS, "Active"), 2, "Active");
  whole(register, at(REGISTER_COLUMNS, "Quantity"), 2, 1);
  dates(register, at(REGISTER_COLUMNS, "In lab since"), 2);
  lined(register, 2, REGISTER_COLUMNS.length);
  register.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: REGISTER_COLUMNS.length } };
  data.assets.forEach((asset, index) => {
    register.getRow(2 + index).values = [asset.lab, asset.item, asset.tag, asset.kind === "tool" ? "Tool" : "Equipment", asset.type, asset.model, asset.serial, asset.quantity, asset.location, asset.since ? new Date(`${asset.since}T00:00:00Z`) : null, "Yes"];
  });

  // ---- a week
  function weekTab(name: string, ending: string | null, assets: TemplateAsset[]) {
    const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 4, xSplit: 3 }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    sheet.columns = [16, 34, 18, 10, 14, 15, 14, 22, 26, 12, 20, 14, 14, 40].map((width) => ({ width }));
    sheet.getCell("A1").value = "Week ending";
    sheet.getCell("B1").value = ending ? new Date(`${ending}T00:00:00Z`) : null;
    sheet.getCell("B1").numFmt = "dd/mm/yyyy";
    sheet.getCell("B1").alignment = { horizontal: "left" };
    sheet.getCell("A2").value = "Prepared by";
    for (const cell of ["A1", "A2"]) sheet.getCell(cell).font = { bold: true };
    for (const cell of ["B1", "B2"]) sheet.getCell(cell).border = { bottom: { style: "thin", color: { argb: INK } } };
    sheet.getRow(4).values = WEEK_COLUMNS;
    head(sheet, 4);
    choose(sheet, at(WEEK_COLUMNS, "Lab"), 5, "Lab");
    whole(sheet, at(WEEK_COLUMNS, "Quantity"), 5, 1);
    choose(sheet, at(WEEK_COLUMNS, "Availability"), 5, "Availability");
    choose(sheet, at(WEEK_COLUMNS, "Condition"), 5, "Condition");
    dates(sheet, at(WEEK_COLUMNS, "Date checked"), 5);
    choose(sheet, at(WEEK_COLUMNS, "Issue type"), 5, "Issue type", false);
    choose(sheet, at(WEEK_COLUMNS, "Action needed"), 5, "Action needed", false);
    choose(sheet, at(WEEK_COLUMNS, "Priority"), 5, "Priority");
    choose(sheet, at(WEEK_COLUMNS, "Owner"), 5, "Owner", false);
    dates(sheet, at(WEEK_COLUMNS, "Due date"), 5);
    choose(sheet, at(WEEK_COLUMNS, "Status"), 5, "Status", false);
    lined(sheet, 5, WEEK_COLUMNS.length);
    sheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: WEEK_COLUMNS.length } };
    const condition = columnLetter(at(WEEK_COLUMNS, "Condition"));
    const tint = (text: string, colour: string, priority: number) => ({ type: "containsText" as const, operator: "containsText" as const, text, priority, style: { fill: { type: "pattern" as const, pattern: "solid" as const, bgColor: { argb: colour } } } });
    sheet.addConditionalFormatting({ ref: `${condition}5:${condition}${4 + ROWS}`, rules: [tint("Not working", "FFF8D4D4", 1), tint("Missing", "FFF8D4D4", 1), tint("Needs repair", "FFFDECC8", 2), tint("Incomplete", "FFFDECC8", 2), tint("Not tested", "FFE6E9EE", 3), tint("Working", "FFD9F2E3", 4)] });
    // What the lab has, ready to be checked: only the Condition and the date are left to fill in.
    assets.forEach((asset, index) => (sheet.getRow(5 + index).values = [asset.lab, asset.item, asset.tag, asset.quantity]));
  }
  weekTab(`WEEK ${data.week}`, data.week, data.assets);
  weekTab("Template", null, []);

  const choices = book.addWorksheet("Lists");
  lists.forEach(([title, values], index) => {
    choices.getColumn(index + 1).width = Math.max(14, Math.min(40, Math.max(title.length, ...values.map((value) => value.length)) + 2));
    choices.getCell(1, index + 1).value = title;
    values.forEach((value, row) => (choices.getCell(row + 2, index + 1).value = value));
  });
  head(choices, 1);

  return Buffer.from(await book.xlsx.writeBuffer());
}

/** The workbook for a week: blank, or filled in with what one lab has. Only labs the person may see are offered or filled in. */
export async function templateFor(tx: Tx, actor: Actor, query: { labId: string | null; week: string }): Promise<{ bytes: Buffer; name: string }> {
  if (!isDate(query.week) || !isFriday(query.week)) throw validation([{ path: "week", message: "Reporting weeks end on a Friday." }]);
  const labs = await visibleLabs(tx, actor);
  const lab = query.labId ? labs.find((one) => one.id === query.labId) : null;
  if (query.labId && !lab) throw notFound("That lab no longer exists.");
  const lists = await loadLists(tx);
  const assets = lab
    ? rows<TemplateAsset>(
        await tx.execute(sql`
          select ${lab.code}::text as lab, n.name as item, i.tag, i.kind, p.label as type, i.model, i.serial, i.quantity, i.location, to_char(i.in_lab_since, 'YYYY-MM-DD') as since
          from items i join item_names n on n.id = i.name_id left join ref_options p on p.id = i.product_type_id
          where i.lab_id = ${lab.id} and i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply'
          order by n.name, i.tag`),
      )
    : [];
  if (assets.length > MOST_ASSETS) throw validation([{ path: "lab", message: `This lab has ${assets.length.toLocaleString("en-GB")} records. One workbook lists up to ${MOST_ASSETS.toLocaleString("en-GB")}, which is what an import reads from one tab: record this lab's week in AssetFlow itself.` }]);
  const bytes = await buildWorkbook({
    week: query.week,
    labs: (lab ? [lab] : labs).map((one) => one.code),
    productTypes: lists.productTypes.map((choice) => choice.label),
    issueTypes: lists.issueTypes.map((choice) => choice.label),
    actions: lists.actions.map((choice) => choice.label),
    priorities: lists.priorities.map((choice) => choice.label),
    people: lists.people.map((person) => person.name),
    assets,
  });
  return { bytes, name: `${lab ? lab.code : "Asset-Management"}-week-${query.week}.xlsx`.replace(/[^A-Za-z0-9._-]/g, "_") };
}

// ---- the same two tabs, filled in: what an export looks like -------------------------------------------------

export type FilledWeekRow = {
  lab: string; item: string; tag: string; quantity: number;
  /** As the import reads them: Available, Missing, Loaned, Under repair; Working, Needs repair, Not working, Not tested, Incomplete, Missing. Empty: not checked. */
  availability: string; condition: string;
  dateChecked: string | null;
  issueType: string; action: string; priority: string; owner: string; due: string | null; status: string; remarks: string;
};

/** Text typed by people is written as text: a cell that begins with = + - or @ would otherwise be run as a formula. */
const asText = (value: string | number | null | undefined): string | number => (typeof value === "number" ? value : /^[=+\-@\t\r]/.test(value ?? "") ? `'${value}` : (value ?? ""));
const day = (date: string | null) => (date ? new Date(`${date.slice(0, 10)}T00:00:00Z`) : null);

/**
 * Adds an Asset_Register tab and a WEEK <Friday> tab to a workbook, in exactly the layout of the workbook
 * people fill in, with what was recorded. A report exported this way reads the same as one filled in by hand,
 * and can be imported into another copy of AssetFlow as it is.
 */
export function addTemplateTabs(book: ExcelJS.Workbook, data: { week: string; preparedBy: string | null; assets: TemplateAsset[]; rows: FilledWeekRow[] }) {
  const head = (sheet: ExcelJS.Worksheet, rowNumber: number) => {
    const row = sheet.getRow(rowNumber);
    row.height = 32;
    row.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: INK } };
      cell.alignment = { vertical: "middle", wrapText: true };
    });
  };
  const register = book.addWorksheet("Asset_Register", { views: [{ state: "frozen", ySplit: 1, xSplit: 3 }], pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  register.columns = [16, 34, 18, 12, 24, 24, 20, 10, 20, 14, 9, 16, 12, 14, 18, 16, 20, 36].map((width) => ({ width }));
  register.getRow(1).values = REGISTER_COLUMNS;
  head(register, 1);
  data.assets.forEach((asset, index) => {
    register.getRow(2 + index).values = [
      asset.lab, asText(asset.item), asText(asset.tag), asset.kind === "tool" ? "Tool" : "Equipment", asText(asset.type), asText(asset.model), asText(asset.serial), asset.quantity, asText(asset.location), day(asset.since), "Yes",
      asText(asset.cpu), asText(asset.ram), asText(asset.storage), asText(asset.os), asText(asset.ipAddress), asText(asset.teachingUse), asText(asset.notes),
    ];
    register.getCell(2 + index, 10).numFmt = "dd/mm/yyyy";
    register.getRow(2 + index).alignment = { vertical: "top", wrapText: true };
  });
  if (data.assets.length) register.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: REGISTER_COLUMNS.length } };
  register.pageSetup.printTitlesRow = "1:1";

  const week = book.addWorksheet(`WEEK ${data.week}`, { views: [{ state: "frozen", ySplit: 4, xSplit: 3 }], pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  week.columns = [16, 34, 18, 10, 14, 15, 14, 22, 26, 12, 20, 14, 14, 40].map((width) => ({ width }));
  week.getCell("A1").value = "Week ending";
  week.getCell("B1").value = day(data.week);
  week.getCell("B1").numFmt = "dd/mm/yyyy";
  week.getCell("B1").alignment = { horizontal: "left" };
  week.getCell("A2").value = "Prepared by";
  week.getCell("B2").value = asText(data.preparedBy);
  for (const cell of ["A1", "A2"]) week.getCell(cell).font = { bold: true };
  week.getRow(4).values = WEEK_COLUMNS;
  head(week, 4);
  data.rows.forEach((row, index) => {
    const at = 5 + index;
    week.getRow(at).values = [row.lab, asText(row.item), asText(row.tag), row.quantity, row.availability, row.condition, day(row.dateChecked), asText(row.issueType), asText(row.action), row.priority, asText(row.owner), day(row.due), row.status, asText(row.remarks)];
    week.getCell(at, 7).numFmt = "dd/mm/yyyy";
    week.getCell(at, 12).numFmt = "dd/mm/yyyy";
    week.getRow(at).alignment = { vertical: "top", wrapText: true };
  });
  if (data.rows.length) {
    week.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: WEEK_COLUMNS.length } };
    const tint = (text: string, colour: string, priority: number) => ({ type: "containsText" as const, operator: "containsText" as const, text, priority, style: { fill: { type: "pattern" as const, pattern: "solid" as const, bgColor: { argb: colour } } } });
    week.addConditionalFormatting({ ref: `F5:F${4 + data.rows.length}`, rules: [tint("Not working", "FFF8D4D4", 1), tint("Missing", "FFF8D4D4", 1), tint("Needs repair", "FFFDECC8", 2), tint("Incomplete", "FFFDECC8", 2), tint("Not tested", "FFE6E9EE", 3), tint("Working", "FFD9F2E3", 4)] });
  }
  week.pageSetup.printTitlesRow = "4:4";
}