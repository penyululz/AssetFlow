/**
 * Reads a weekly-report workbook of the kind the labs kept before this system: an ITEM REGISTER tab and
 * one tab per week ("WEEK 2026-08-14"), or a single flat tab with the same column headings.
 *
 * Reading changes nothing. It turns the workbook into rows and says, row by row, what cannot be used and
 * why. Nothing is guessed: a row without a condition is a problem, not a working unit, and a tab whose
 * dates disagree with each other is reported, not resolved.
 */
import { isDate, isFriday } from "@/lib/domain/weeks";
import { validation } from "../errors";
import type { Condition, Presence } from "../inspections/inspections";
import { cellKey, loadGrids, type CellValue, type Grid } from "./workbook-load";

export type Problem = { sheet: string; row: number | null; message: string };
export type RegisterRow = {
  row: number; room: string; type: string | null; item: string; baseline: number | null; model: string | null; since: string | null; active: boolean;
  /** The tab the row is on, for naming it in a problem. */
  sheet: string;
  /** The institution's own number for the asset (Asset number column), tidied; null when the column is absent or empty. */
  assetNumber: string | null;
  /** The name in the Person in charge column, tidied; null when absent or empty. */
  person: string | null;
  /** The asset ID the row gives: what its Asset ID column says, or, in an older workbook, its unit-ID cell when that is one ID (see assetIdOf). Such a row is its own record. */
  assetId: string | null;
  /** True when it came from an Asset ID column, where it is the record's ID exactly as written. */
  explicitId: boolean;
  /** What the asset-ID cell says when it is not one ID (several, or a description). Kept as words. */
  unitText: string | null;
  kind: "equipment" | "tool" | null;
  serial: string | null; location: string | null; teachingUse: string | null; notes: string | null; ipAddress: string | null;
  specs: Record<string, string>;
};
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
  /** The asset ID the row gives. From an Asset ID column it names one record and is never set aside; from an older workbook's unit-ID cell it is a description that may be one. */
  assetId: string | null;
  explicitId: boolean;
  /** The problem and the work the row asks for, as the workbook words them. Null where the row says none. */
  fault: string | null;
  action: string | null;
  owner: string | null;
  targetDate: string | null;
  status: string | null;
  priority: string | null;
  remarks: string | null;
};

/**
 * An asset ID is one label with no spaces that has a digit in it (TTCMTNG0013, NET-EQ-0004, PC/12). A cell
 * holding several of them, or a description such as "Office desktop No. 60", is not one ID and is kept as words.
 */
export function assetIdOf(text: string | null): string | null {
  return text && /^[A-Za-z0-9][A-Za-z0-9._/-]{2,39}$/.test(text) && /\d/.test(text) ? text : null;
}

/**
 * What an Asset ID column says, as the application itself stores an asset ID: trimmed, inner spaces collapsed,
 * 40 characters at most, anything else allowed (A1, SPARE, Office PC). Longer is a mistake to be said, not an
 * ID to be dropped. Returns `undefined` for one that is too long.
 */
export function explicitAssetIdOf(text: string | null): string | null | undefined {
  const tag = text?.trim().replace(/\s+/g, " ") || null;
  return tag && tag.length > 40 ? undefined : tag;
}

/** "None", "No action", "Not required" and the like: the workbook's way of saying there is nothing. */
const nothing = (text: string | null, quiet: string[]) => (text && !quiet.includes(key(text)) ? text : null);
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
/** How much of a row's action and remarks columns is kept with its result. More than this is said, not dropped quietly. */
export const NOTE_LIMIT = 320;

type Cell = CellValue | undefined | null;
/** A cell's value as it is (text, number or date), or null when the cell holds nothing. */
const plain = (value: Cell): CellValue | null => value ?? null;
const words = (value: Cell): string | null => {
  if (value === null || value === undefined) return null;
  return typeof value === "object" ? value.date : String(value).replace(/\s+/g, " ").trim() || null;
};
const key = (text: string | null) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A date cell as YYYY-MM-DD. Text is read as day/month/year, the order used in these workbooks; anything else is not a date. */
export function dateOf(value: Cell): string | null {
  const found = plain(value);
  if (found !== null && typeof found === "object") return isDate(found.date) ? found.date : null;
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
type Row = Map<number, CellValue>;
/**
 * Headings of the workbook AssetFlow makes itself, as the names the older workbooks use for the
 * same columns. Every wording is read, including that of 3.3 ("Lab", "In lab since", "Teaching use").
 */
const SHARED_HEADINGS: Record<string, string> = { site: "room", lab: "room", item: "equipment item", "item name": "equipment item", "asset tag": "asset id" };
const REGISTER_HEADINGS: Record<string, string> = {
  ...SHARED_HEADINGS, quantity: "baseline quantity", "product type": "equipment type", "serial number": "serial number s", location: "station storage",
  "in lab since": "date added", "at this site since": "date added", "used for": "teaching use", notes: "register notes", "operating system": "os", "ip address": "ip",
};
const WEEK_HEADINGS: Record<string, string> = {
  ...SHARED_HEADINGS, "issue type": "fault category", "action needed": "required action", owner: "action owner", "due date": "target date", status: "resolution status",
};

/** Finds the heading row: the first row among the top 60 that has every wanted heading. */
function headings(sheet: Grid, wanted: string[], same: Record<string, string> = {}): { row: number; columns: Columns } | null {
  for (let number = 1; number <= Math.min(60, sheet.lastRow); number++) {
    const columns: Columns = {};
    sheet.rows.get(number)?.forEach((value, column) => {
      const said = key(words(value));
      const name = same[said] ?? said;
      if (name && columns[name] === undefined) columns[name] = column;
    });
    if (wanted.every((name) => columns[name] !== undefined)) return { row: number, columns };
  }
  return null;
}

function readRegister(sheet: Grid, problems: Problem[]): RegisterRow[] {
  const head = headings(sheet, ["room", "equipment item", "baseline quantity"], REGISTER_HEADINGS);
  if (!head) return [];
  // Rows that hold something beyond the supported number are never dropped quietly: the workbook is refused.
  if (sheet.lastRow > head.row + MAX_ROWS) {
    throw validation([{ path: "fileId", message: `The tab ${sheet.name} has entries beyond row ${head.row + MAX_ROWS}. Up to ${MAX_ROWS.toLocaleString("en-GB")} rows of entries are supported in one tab: split it before importing.` }]);
  }  const at = (row: Row, name: string) => (head.columns[name] ? row.get(head.columns[name]!) : null);
  const found: RegisterRow[] = [];
  for (const [number, row] of sheet.rows) {
    if (number <= head.row) continue;
    const room = words(at(row, "room"));
    const item = words(at(row, "equipment item"));
    if (!room && !item) continue;
    if (!room || !item) {
      problems.push({ sheet: sheet.name, row: number, message: !room ? `${item} has no site.` : "The row names a site but no item." });
      continue;
    }
    const baseline = plain(at(row, "baseline quantity"));
    if (baseline !== null && !(typeof baseline === "number" && Number.isInteger(baseline) && baseline >= 0)) problems.push({ sheet: sheet.name, row: number, message: `${item}: the baseline quantity "${words(at(row, "baseline quantity"))}" is not a whole number, so it is not used.` });
    const units = words(at(row, "asset unit id s"));
    const stated = explicitAssetIdOf(words(at(row, "asset id")));
    if (stated === undefined) {
      problems.push({ sheet: sheet.name, row: number, message: `${item}: the asset ID is longer than 40 characters, so the row is left out. Shorten it.` });
      continue;
    }
    const assetNumber = words(at(row, "asset number"));
    if (assetNumber && assetNumber.length > 60) {
      problems.push({ sheet: sheet.name, row: number, message: `${item}: the asset number is longer than 60 characters, so the row is left out. Shorten it.` });
      continue;
    }
    const person = words(at(row, "person in charge"));
    if (person && person.length > 120) {
      problems.push({ sheet: sheet.name, row: number, message: `${item}: the person in charge is longer than 120 characters, so the row is left out. Shorten the name.` });
      continue;
    }
    const kindSaid = key(words(at(row, "kind")));
    if (kindSaid && kindSaid !== "equipment" && kindSaid !== "tool") problems.push({ sheet: sheet.name, row: number, message: `${item}: kind "${words(at(row, "kind"))}" is not Equipment or Tool, so it is recorded as equipment. Supplies are kept in stock, not imported here.` });
    const specs = Object.fromEntries((["cpu", "ram", "storage", "os"] as const).map((name) => [name, words(at(row, name))] as const).filter((entry): entry is [typeof entry[0], string] => Boolean(entry[1])).map(([name, value]) => [name, value.slice(0, 200)]));
    found.push({
      row: number, sheet: sheet.name, assetNumber, person, room, item, type: words(at(row, "equipment type")), model: words(at(row, "brand model")), since: dateOf(at(row, "date added")),
      baseline: typeof baseline === "number" && Number.isInteger(baseline) && baseline >= 0 ? baseline : null,
      active: key(words(at(row, "active"))) !== "no",
      assetId: stated ?? assetIdOf(units), explicitId: Boolean(stated), unitText: assetIdOf(units) ? null : units,
      kind: kindSaid === "tool" ? "tool" : kindSaid === "equipment" ? "equipment" : null,
      serial: words(at(row, "serial number s")), location: words(at(row, "station storage")), teachingUse: words(at(row, "teaching use")), notes: words(at(row, "register notes")), ipAddress: words(at(row, "ip")),
      specs,
    });
  }
  return found;
}

function readWeek(sheet: Grid, problems: Problem[]): WeekSheet | null {
  const head = headings(sheet, ["room", "equipment item", "quantity", "condition"], WEEK_HEADINGS);
  if (!head) return null;
  // Rows that hold something beyond the supported number are never dropped quietly: the workbook is refused.
  if (sheet.lastRow > head.row + MAX_ROWS) {
    throw validation([{ path: "fileId", message: `The tab ${sheet.name} has entries beyond row ${head.row + MAX_ROWS}. Up to ${MAX_ROWS.toLocaleString("en-GB")} rows of entries are supported in one tab: split it before importing.` }]);
  }  const at = (row: Row, name: string) => (head.columns[name] ? row.get(head.columns[name]!) : null);
  const say = (row: number | null, message: string) => problems.push({ sheet: sheet.name, row, message });

  // "Week ending" and "Prepared by" sit above the heading row, each followed by its value.
  let statedDate: string | null = null;
  let preparedBy: string | null = null;
  for (const [number, row] of sheet.rows) {
    if (number >= head.row) continue;
    row.forEach((cell, column) => {
      // A label merged across several cells is read once, at the cell that holds it; the value is the next cell that holds something of its own.
      if (sheet.aliases.has(cellKey(number, column))) return;
      const label = key(words(cell));
      if (label !== "week ending" && label !== "prepared by") return;
      for (let next = column + 1; next <= column + 8; next++) {
        const value = row.get(next);
        if (plain(value) === null || (sheet.aliases.has(cellKey(number, next)) && key(words(value)) === label)) continue;
        if (label === "week ending") statedDate ??= dateOf(value);
        else preparedBy ??= words(value);
        break;
      }
    });
  }
  const named = /(\d{4})-(\d{2})-(\d{2})/.exec(sheet.name);
  const nameDate = named && isDate(named[0]) ? named[0] : null;

  const rows: EntryRow[] = [];
  let skipped = 0;
  const checked = new Set<string>();
  for (const [number, row] of sheet.rows) {
    if (number <= head.row) continue;
    const room = words(at(row, "room"));
    const item = words(at(row, "equipment item"));
    if (!room && !item) continue;
    const problem = (message: string) => {
      say(number, message);
      skipped++;
    };
    if (!room || !item) {
      problem(!room ? `${item} has no site, so it cannot be placed.` : "The row names a site but no item.");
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
    const full = [
      extra("Units", "asset unit id s"), extra("Fault", "fault category", ["none"]), extra("Action", "required action", ["no action"]), extra("Owner", "action owner"),
      extra("Target", "target date"), extra("Status", "resolution status", ["not required"]), extra("Resolved", "resolution date"), extra("Remarks", "remarks"), extra("Resolution", "resolution notes"),
    ].filter(Boolean).join(" ");
    if (full.length > NOTE_LIMIT) say(number, `${item}: the unit, fault, action and remarks columns hold ${full.length} characters. They are kept as a note of at most ${NOTE_LIMIT}, so the end will be cut off: shorten them, or keep the rest elsewhere.`);
    const note = full.length > NOTE_LIMIT ? `${full.slice(0, NOTE_LIMIT - 1)}…` : full;
    const said = (name: string) => words(at(row, name));
    const stated = explicitAssetIdOf(said("asset id"));
    if (stated === undefined) {
      problem(`${item}: the asset ID is longer than 40 characters. Shorten it`);
      continue;
    }
    rows.push({
      row: number, room, item, quantity, presence, condition, note, dateChecked,
      assetId: stated ?? assetIdOf(said("asset unit id s")), explicitId: Boolean(stated),
      fault: nothing(said("fault category"), ["none", "no issue", "no fault", "n a"]),
      action: nothing(said("required action"), ["no action", "no action needed", "none", "n a"]),
      owner: said("action owner"),
      targetDate: dateOf(at(row, "target date")),
      status: nothing(said("resolution status"), ["not required", "n a"]),
      priority: said("priority"),
      remarks: said("remarks"),
    });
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

/** Reads a workbook. Throws if the bytes are not a workbook, or it is too large to read safely, or a tab has more rows than are supported. */
export async function readWorkbook(bytes: Buffer): Promise<Workbook> {
  return readGrids(await loadGrids(bytes));
}

/** The same, from tabs that have already been loaded. */
export function readGrids(grids: Grid[]): Workbook {
  const book = { worksheets: grids };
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
  if (weeks.length === 0 && register.length === 0) problems.push({ sheet: "", row: null, message: "No tab in this workbook has the headings Site (or Lab or Room), Item, Quantity and Condition, so there is nothing to import." });
  return { register, weeks, rooms, problems };
}
