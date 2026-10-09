/**
 * Makes the blank inventory workbook people can fill in before (or instead of) typing into the application.
 * Its tabs and headings are the ones "Import a workbook" reads (lib/server/workbook.ts), so it imports as it is.
 *
 *   npx tsx scripts/make-inventory-workbook.ts [week-ending YYYY-MM-DD] [output.xlsx]
 */
import ExcelJS from "exceljs";
import { mkdirSync } from "node:fs";
import path from "node:path";

const friday = (() => {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + ((5 - day.getUTCDay() + 7) % 7));
  return day.toISOString().slice(0, 10);
})();
const week = process.argv[2] ?? friday;
const output = path.resolve(process.argv[3] ?? "docs/templates/Lab-Inventory-Workbook.xlsx");
const ROWS = 300;

const book = new ExcelJS.Workbook();
const ink = "FF1F2A37";
const head = (sheet: ExcelJS.Worksheet, rowNumber: number) => {
  const row = sheet.getRow(rowNumber);
  row.height = 32;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ink } };
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = { bottom: { style: "thin", color: { argb: ink } } };
  });
};
const list = (sheet: ExcelJS.Worksheet, column: string, from: number, values: string[], optional = true) => {
  for (let row = from; row < from + ROWS; row++) {
    sheet.getCell(`${column}${row}`).dataValidation = { type: "list", allowBlank: optional, formulae: [`"${values.join(",")}"`], showErrorMessage: true, errorTitle: "Choose from the list", error: `One of: ${values.join(", ")}` };
  }
};
const whole = (sheet: ExcelJS.Worksheet, column: string, from: number, least: number) => {
  for (let row = from; row < from + ROWS; row++) {
    sheet.getCell(`${column}${row}`).dataValidation = { type: "whole", operator: "greaterThanOrEqual", allowBlank: true, formulae: [least], showErrorMessage: true, errorTitle: "A whole number", error: `A whole number, ${least} or more.` };
  }
};
const dates = (sheet: ExcelJS.Worksheet, column: string, from: number) => {
  for (let row = from; row < from + ROWS; row++) sheet.getCell(`${column}${row}`).numFmt = "dd/mm/yyyy";
};
const lined = (sheet: ExcelJS.Worksheet, from: number, columns: number) => {
  for (let row = from; row < from + ROWS; row++) {
    for (let column = 1; column <= columns; column++) sheet.getCell(row, column).border = { bottom: { style: "hair", color: { argb: "FFB8C0CC" } } };
  }
};

// ---- how to use ------------------------------------------------------------------------------------------
const guide = book.addWorksheet("How to use");
guide.getColumn(1).width = 110;
const lines: [string, boolean?][] = [
  ["Lab inventory workbook", true],
  [""],
  ["1. Equipment_Register: the list of what each lab has", true],
  ["One row for each kind of item in each room. Fill this in once; add rows when something new arrives."],
  ["Room is the lab's name, typed exactly the same way every time (for example: Physics Lab). Baseline quantity is how many the lab should have."],
  [""],
  [`2. WEEK ${week}: this week's check`, true],
  ["One row for each item you checked. Type the room and item name exactly as in the register."],
  ["Quantity is how many units this row is about. If 10 microscopes are checked and 8 work but 2 need repair, write two rows: 8 Working and 2 Needs repair."],
  ["Condition must be chosen from the list: Working, Needs repair, Not working, Not tested, Incomplete or Missing. A row with no condition is not counted as working."],
  ["Availability may be left empty (it then means Available). The other choices are Missing, Loaned and Under repair."],
  ["Date checked is the day you looked at it, as day/month/year. It must fall in the week that ends on the Friday at the top of the tab."],
  ["Fill in Prepared by at the top with your name."],
  ["Room, Equipment / item, Quantity, Availability, Condition and Date checked are what the import records as the result of the check."],
  ["The other columns (Asset / unit ID(s), Fault category, Required action, Action owner, Target date, Resolution status, Remarks) are kept only as one note of text on that result, up to 320 characters in all; anything longer is cut and the import says so. They do not create work orders, owners or deadlines: raise those in Asset Management."],
  [""],
  ["3. Next week", true],
  ["Right-click the tab named Template, choose Move or Copy, tick Create a copy, and rename the copy WEEK followed by that week's Friday as year-month-day."],
  [`For example the week after this one is WEEK ${new Date(new Date(`${week}T00:00:00Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10)}. Then type the same Friday into its Week ending cell.`],
  [""],
  ["4. Putting it into Asset Management", true],
  ["An administrator opens Import a workbook, chooses this file, and is shown everything that will be added and every row with a problem before anything is saved."],
  ["Do not rename the headings or the tabs' first word, and do not merge cells in the tables: that is how the import recognises them."],
];
lines.forEach(([text, bold], index) => {
  const cell = guide.getCell(index + 1, 1);
  cell.value = text;
  cell.alignment = { wrapText: true, vertical: "top" };
  cell.font = index === 0 ? { bold: true, size: 16 } : { bold: Boolean(bold), size: 11 };
});

// ---- the register ----------------------------------------------------------------------------------------
const register = book.addWorksheet("Equipment_Register", { views: [{ state: "frozen", ySplit: 1 }] });
register.columns = [
  { header: "Room", width: 22 }, { header: "Equipment / item", width: 34 }, { header: "Equipment type", width: 22 }, { header: "Brand / model", width: 24 },
  { header: "Baseline quantity", width: 12 }, { header: "Date added", width: 14 }, { header: "Active", width: 9 },
];
head(register, 1);
whole(register, "E", 2, 0);
dates(register, "F", 2);
list(register, "G", 2, ["Yes", "No"]);
lined(register, 2, 7);
register.autoFilter = "A1:G1";

// ---- a week ----------------------------------------------------------------------------------------------
const CONDITIONS = ["Working", "Needs repair", "Not working", "Not tested", "Incomplete", "Missing"];
function weekTab(name: string, ending: string | null) {
  const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 4 }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  sheet.columns = [22, 34, 18, 10, 14, 15, 14, 18, 26, 18, 14, 16, 36].map((width) => ({ width }));
  sheet.getCell("A1").value = "Week ending";
  sheet.getCell("B1").value = ending ? new Date(`${ending}T00:00:00Z`) : null;
  sheet.getCell("B1").numFmt = "dd/mm/yyyy";
  sheet.getCell("B1").alignment = { horizontal: "left" };
  sheet.getCell("A2").value = "Prepared by";
  for (const cell of ["A1", "A2"]) sheet.getCell(cell).font = { bold: true };
  for (const cell of ["B1", "B2"]) sheet.getCell(cell).border = { bottom: { style: "thin", color: { argb: ink } } };
  sheet.getRow(4).values = ["Room", "Equipment / item", "Asset / unit ID(s)", "Quantity", "Availability", "Condition", "Date checked", "Fault category", "Required action", "Action owner", "Target date", "Resolution status", "Remarks"];
  head(sheet, 4);
  whole(sheet, "D", 5, 1);
  list(sheet, "E", 5, ["Available", "Missing", "Loaned", "Under repair"]);
  list(sheet, "F", 5, CONDITIONS);
  dates(sheet, "G", 5);
  dates(sheet, "K", 5);
  list(sheet, "L", 5, ["Not required", "Open", "In progress", "Resolved"]);
  lined(sheet, 5, 13);
  sheet.autoFilter = "A4:M4";
  // Conditions that need attention stand out as they are chosen.
  sheet.addConditionalFormatting({
    ref: `F5:F${4 + ROWS}`,
    rules: [
      { type: "containsText", operator: "containsText", text: "Working", priority: 3, style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFD9F2E3" } } } },
      { type: "containsText", operator: "containsText", text: "Not working", priority: 1, style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFF8D4D4" } } } },
      { type: "containsText", operator: "containsText", text: "Missing", priority: 1, style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFF8D4D4" } } } },
      { type: "containsText", operator: "containsText", text: "Needs repair", priority: 2, style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFDECC8" } } } },
      { type: "containsText", operator: "containsText", text: "Incomplete", priority: 2, style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFDECC8" } } } },
    ],
  });
  return sheet;
}
weekTab(`WEEK ${week}`, week);
weekTab("Template", null);

mkdirSync(path.dirname(output), { recursive: true });
await book.xlsx.writeFile(output);
console.log(`Written: ${output} (week ending ${week})`);
