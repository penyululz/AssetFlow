/**
 * Reads a weekly-report workbook of the kind the labs kept before this system: an ITEM REGISTER tab and
 * one tab per week ("WEEK 2026-08-14"), or a single flat tab with the same column headings.
 *
 * Reading changes nothing. It turns the workbook into rows and says, row by row, what cannot be used and
 * why. Nothing is guessed: a row without a condition is a problem, not a working unit, and a tab whose
 * dates disagree with each other is reported, not resolved.
 */
import ExcelJS from "exceljs";
import { isDate, isFriday } from "@/lib/domain/weeks";
import type { Condition, Presence } from "./inspections";

export type Problem = { sheet: string; row: number | null; message: string };
export type RegisterRow = { row: number; room: string; type: string | null; item: string; baseline: number | null; model: string | null; since: string | null; active: boolean };
export type EntryRow = {
  row: number;
  room: string;
  item: string;
  quantity: number;
  presence: Presence;
  condition: Condition;
  /** Everything else the row says, kept as words for the note on the result. */
  note: string;
  dateChecked: string | null;
};
export type WeekSheet = {
  sheet: string;
  /** The date in the tab's name, if it has one. */
  nameDate: string | null;
  /** The date in the tab's "Week ending" cell, if it has one. */
  statedDate: string | null;
  /** The distinct "Date checked" values of its rows. */
  checkedDates: string[];
  /** The week-ending Friday, only when everything the tab says about its date agrees. Otherwise null and `dateNote` says why. */
  weekEnding: string | null;
  dateNote: string | null;
  preparedBy: string | null;
  rows: EntryRow[];
  /** Rows that were read but cannot be used. They are listed in `problems` too. */
  skipped: number;
};
export type Workbook = { register: RegisterRow[]; weeks: WeekSheet[]; rooms: string[]; problems: Problem[] };

const MAX_ROWS = 5000;

/** A cell as plain text, a number or a date. Formulas give their last calculated value; a formula with none gives nothing. */
function plain(value: ExcelJS.CellValue): string | number | Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date || typeof value === "number") return value;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    const cell = value as { result?: ExcelJS.CellValue; richText?: { text: string }[]; text?: string; error?: string; formula?: string; sharedFormula?: string };
    if (cell.richText) return cell.richText.map((part) => part.text).join("").trim() || null;
    if (cell.error) return null;
    if ("result" in cell) return plain(cell.result ?? null);
    if (cell.formula || cell.sharedFormula) return null;
    if (typeof cell.text === "string") return cell.text.trim() || null;
  }
  return null;
}
const words = (value: ExcelJS.CellValue): string | null => {
  const found = plain(value);
  return found === null ? null : found instanceof Date ? found.toISOString().slice(0, 10) : String(found).replace(/\s+/g, " ").trim() || null;
};
const key = (text: string | null) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A date cell as YYYY-MM-DD. Text is read as day/month/year, the order used in these workbooks; anything else is not a date. */
export function dateOf(value: ExcelJS.CellValue): string | null {
  const found = plain(value);
  if (found instanceof Date) return Number.isNaN(found.getTime()) ? null : found.toISOString().slice(0, 10);
  if (typeof found !== "string") return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(found);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(found);
  const parts = iso ? [iso[1]!, iso[2]!, iso[3]!] : dmy ? [dmy[3]!.length === 2 ? `20${dmy[3]}` : dmy[3]!, dmy[2]!, dmy[1]!] : null;
  if (!parts) return null;
  const text = `${parts[0]}-${parts[1]!.padStart(2, "0")}-${parts[2]!.padStart(2, "0")}`;
  return isDate(text) ? text : null;
}

const PRESENCE: Record<string, Presence> = { available: "present", missing: "missing", loaned: "loaned", "under repair": "under_repair" };
const CONDITION: Record<string, Condition> = { working: "working", "needs repair": "needs_repair", "not working": "not_working", "not tested": "not_tested", incomplete: "incomplete" };

type Columns = Record<string, number>;
/** Finds the heading row: the first row among the top 60 that has every wanted heading. */
function headings(sheet: ExcelJS.Worksheet, wanted: string[]): { row: number; columns: Columns } | null {
  for (let number = 1; number <= Math.min(60, sheet.rowCount); number++) {
    const columns: Columns = {};
    sheet.getRow(number).eachCell({ includeEmpty: false }, (cell, column) => {
      const name = key(words(cell.value));
      if (name && columns[name] === undefined) columns[name] = column;
    });
    if (wanted.every((name) => columns[name] !== undefined)) return { row: number, columns };
  }
  return null;
}

function readRegister(sheet: ExcelJS.Worksheet, problems: Problem[]): RegisterRow[] {
  const head = headings(sheet, ["room", "equipment item", "baseline quantity"]);
  if (!head) return [];
  const at = (row: ExcelJS.Row, name: string) => (head.columns[name] ? row.getCell(head.columns[name]!).value : null);
  const found: RegisterRow[] = [];
  for (let number = head.row + 1; number <= Math.min(sheet.rowCount, head.row + MAX_ROWS); number++) {
    const row = sheet.getRow(number);
    const room = words(at(row, "room"));
    const item = words(at(row, "equipment item"));
    if (!room && !item) continue;
    if (!room || !item) {
      problems.push({ sheet: sheet.name, row: number, message: !room ? `${item} has no room.` : "The row names a room but no item." });
      continue;
    }
    const baseline = plain(at(row, "baseline quantity"));
    if (baseline !== null && !(typeof baseline === "number" && Number.isInteger(baseline) && baseline >= 0)) problems.push({ sheet: sheet.name, row: number, message: `${item}: the baseline quantity "${words(at(row, "baseline quantity"))}" is not a whole number, so it is not used.` });
    found.push({
      row: number, room, item, type: words(at(row, "equipment type")), model: words(at(row, "brand model")), since: dateOf(at(row, "date added")),
      baseline: typeof baseline === "number" && Number.isInteger(baseline) && baseline >= 0 ? baseline : null,
      active: key(words(at(row, "active"))) !== "no",
    });
  }
  return found;
}

function readWeek(sheet: ExcelJS.Worksheet, problems: Problem[]): WeekSheet | null {
  const head = headings(sheet, ["room", "equipment item", "quantity", "condition"]);
  if (!head) return null;
  const at = (row: ExcelJS.Row, name: string) => (head.columns[name] ? row.getCell(head.columns[name]!).value : null);
  const say = (row: number | null, message: string) => problems.push({ sheet: sheet.name, row, message });

  // "Week ending" and "Prepared by" sit above the heading row, each followed by its value.
  let statedDate: string | null = null;
  let preparedBy: string | null = null;
  for (let number = 1; number < head.row; number++) {
    const row = sheet.getRow(number);
    row.eachCell({ includeEmpty: false }, (cell, column) => {
      if (cell.master !== cell) return;
      const label = key(words(cell.value));
      if (label !== "week ending" && label !== "prepared by") return;
      for (let next = column + 1; next <= column + 4; next++) {
        const value = row.getCell(next);
        if (value.master !== value && value.master === cell) continue;
        if (plain(value.value) === null) continue;
        if (label === "week ending") statedDate ??= dateOf(value.value);
        else preparedBy ??= words(value.value);
        break;
      }
    });
  }
  const named = /(\d{4})-(\d{2})-(\d{2})/.exec(sheet.name);
  const nameDate = named && isDate(named[0]) ? named[0] : null;

  const rows: EntryRow[] = [];
  let skipped = 0;
  const checked = new Set<string>();
  for (let number = head.row + 1; number <= Math.min(sheet.rowCount, head.row + MAX_ROWS); number++) {
    const row = sheet.getRow(number);
    const room = words(at(row, "room"));
    const item = words(at(row, "equipment item"));
    if (!room && !item) continue;
    const problem = (message: string) => {
      say(number, message);
      skipped++;
    };
    if (!room || !item) {
      problem(!room ? `${item} has no room, so it cannot be placed in a lab.` : "The row names a room but no item.");
      continue;
    }
    const quantity = plain(at(row, "quantity"));
    if (!(typeof quantity === "number" && Number.isInteger(quantity) && quantity >= 1)) {
      problem(`${item}: the quantity ${quantity === null ? "is empty" : `"${words(at(row, "quantity"))}" is not a whole number of 1 or more`}.`);
      continue;
    }
    const availability = key(words(at(row, "availability")));
    const conditionText = key(words(at(row, "condition")));
    // A missing unit has no condition to state. Otherwise the condition must be one the workbook's own list offers.
    const presence: Presence | undefined = conditionText === "missing" ? "missing" : availability ? PRESENCE[availability] : "present";
    if (!presence) {
      problem(`${item}: availability "${words(at(row, "availability"))}" has no equivalent here (only Available, Missing, Loaned and Under repair do).`);
      continue;
    }
    const condition: Condition | undefined = presence === "missing" ? "not_tested" : CONDITION[conditionText];
    if (!condition) {
      problem(`${item}: ${conditionText ? `condition "${words(at(row, "condition"))}" is not one of Working, Needs repair, Not working, Not tested, Incomplete or Missing` : "no condition is given. It is not assumed to be working"}.`);
      continue;
    }
    const dateChecked = dateOf(at(row, "date checked"));
    if (dateChecked) checked.add(dateChecked);
    const extra = (label: string, name: string, quiet: string[] = []) => {
      const value = words(at(row, name));
      return value && !quiet.includes(key(value)) ? `${label}: ${value}.` : "";
    };
    const note = [
      extra("Units", "asset unit id s"), extra("Fault", "fault category", ["none"]), extra("Action", "required action", ["no action"]), extra("Owner", "action owner"),
      extra("Target", "target date"), extra("Status", "resolution status", ["not required"]), extra("Resolved", "resolution date"), extra("Remarks", "remarks"), extra("Resolution", "resolution notes"),
    ].filter(Boolean).join(" ");
    rows.push({ row: number, room, item, quantity, presence, condition, note, dateChecked });
  }
  if (rows.length === 0 && skipped === 0) return null; // a template tab with headings and nothing entered

  const checkedDates = [...checked].sort();
  // The week is only taken as known when the tab's name, its "Week ending" cell and its rows do not contradict each other.
  const candidates = [...new Set([nameDate, statedDate].filter((date): date is string => Boolean(date)))];
  let weekEnding: string | null = null;
  let dateNote: string | null = null;
  const show = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  if (candidates.length === 0) dateNote = `This tab does not say which week it is for${checkedDates.length ? ` (its rows are dated ${checkedDates.map(show).join(", ")})` : ""}. Enter the week-ending Friday.`;
  else if (candidates.length > 1) dateNote = `The tab is named for ${show(nameDate!)} but its Week ending cell says ${show(statedDate!)}${checkedDates.length ? `, and its rows are dated ${checkedDates.map(show).join(", ")}` : ""}. Day and month may have been swapped. Enter the right week-ending Friday.`;
  else if (!isFriday(candidates[0]!)) dateNote = `${show(candidates[0]!)} is not a Friday. Reporting weeks end on a Friday: enter the Friday this tab is for.`;
  else {
    const week = candidates[0]!;
    const start = new Date(`${week}T00:00:00Z`).getTime() - 6 * 86_400_000;
    const outside = checkedDates.filter((date) => new Date(`${date}T00:00:00Z`).getTime() < start || date > week);
    if (outside.length) dateNote = `The tab is for the week ending ${show(week)}, but rows are dated ${outside.map(show).join(", ")}, which is outside that week. Check the date before importing.`;
    else weekEnding = week;
  }
  if (dateNote) say(null, dateNote);
  return { sheet: sheet.name, nameDate, statedDate, checkedDates, weekEnding, dateNote, preparedBy, rows, skipped };
}

/** Reads a workbook. Throws only if the bytes are not a workbook at all. */
export async function readWorkbook(bytes: Buffer): Promise<Workbook> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const problems: Problem[] = [];
  let register: RegisterRow[] = [];
  const weeks: WeekSheet[] = [];
  for (const sheet of book.worksheets) {
    if (key(sheet.name).includes("template")) continue; // the blank tab that weeks are copied from
    if (register.length === 0 && key(sheet.name).includes("register")) {
      register = readRegister(sheet, problems);
      if (register.length) continue;
    }
    const week = readWeek(sheet, problems);
    if (week) weeks.push(week);
  }
  const rooms = [...new Set([...register.map((row) => row.room), ...weeks.flatMap((week) => week.rows.map((row) => row.room))])].sort();
  if (weeks.length === 0 && register.length === 0) problems.push({ sheet: "", row: null, message: "No tab in this workbook has the headings Room, Equipment / item, Quantity and Condition, so there is nothing to import." });
  return { register, weeks, rooms, problems };
}
