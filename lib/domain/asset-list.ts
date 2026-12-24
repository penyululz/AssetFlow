/**
 * A list somebody already keeps (a spreadsheet of their own, in any layout), read into AssetFlow's fields.
 *
 * These are the rules with no file and no database behind them, shared by the screen that offers the matching and the
 * import that uses it: which row holds the headings, what each column probably is, and how the values people type are
 * read. A suggestion is only ever a suggestion: the person sees every column and can change it. A value that cannot be
 * read with certainty is never guessed: it is kept in the notes in its own words.
 */
import { isDate } from "./weeks";

/** A cell as the workbook reader gives it. */
export type ListCell = string | number | { date: string } | null | undefined;

export const LIST_FIELDS = [
  { key: "name", label: "Item name" },
  { key: "tag", label: "Asset tag" },
  { key: "assetNumber", label: "Asset number" },
  { key: "serial", label: "Serial number" },
  { key: "type", label: "Product type" },
  { key: "kind", label: "Kind (equipment, tool or supply)" },
  { key: "brand", label: "Brand" },
  { key: "model", label: "Model" },
  { key: "quantity", label: "Quantity" },
  { key: "unit", label: "Stock unit, for supplies" },
  { key: "site", label: "Site" },
  { key: "place", label: "Room or storage" },
  { key: "location", label: "Spot in the room" },
  { key: "person", label: "Person in charge" },
  { key: "purchaseDate", label: "Purchase date" },
  { key: "cost", label: "Price of one" },
  { key: "currency", label: "Currency of the price" },
  { key: "supplier", label: "Supplier" },
  { key: "warrantyEnd", label: "Warranty end" },
  { key: "ipAddress", label: "IP address" },
  { key: "notes", label: "Notes" },
  { key: "keep", label: "Keep in the notes, with its heading" },
  { key: "skip", label: "Leave out" },
] as const;
export type ListField = (typeof LIST_FIELDS)[number]["key"];
/** Fields that more than one column may go to. */
export const SHARED_FIELDS: readonly ListField[] = ["keep", "skip"];
export const isListField = (value: unknown): value is ListField => LIST_FIELDS.some((field) => field.key === value);

/**
 * The headings each field is recognised by, the most exact first. A field takes the first one the list has, so "Item
 * name" wins over "Description". `place` comes before `location`: a list with one "Location" column means the room.
 */
const HEADINGS: [ListField, string[]][] = [
  ["name", ["item name", "asset name", "equipment name", "name of item", "name of asset", "name of equipment", "equipment item", "device name", "product name", "tool name", "item", "asset", "equipment", "device", "tool", "product", "name", "item description", "asset description", "equipment description", "description", "title", "article"]],
  ["tag", ["asset tag", "asset id", "tag", "tag number", "tag no", "tag id", "asset code", "item code", "item id", "equipment id", "equipment code", "device id", "inventory tag", "unit id", "barcode", "qr code", "label", "id", "code"]],
  ["assetNumber", ["asset number", "asset no", "asset num", "inventory number", "inventory no", "property number", "property no", "fixed asset number", "fixed asset no"]],
  ["serial", ["serial number", "serial no", "serial num", "serial", "serial number s", "manufacturer serial number", "s n", "sn", "service tag"]],
  ["type", ["product type", "equipment type", "asset type", "item type", "device type", "type", "asset category", "item category", "product category", "category", "classification", "class"]],
  ["kind", ["kind"]],
  ["brand", ["brand", "make", "manufacturer", "brand name", "maker"]],
  ["model", ["model", "model number", "model no", "model name", "brand model", "make model", "brand and model", "make and model"]],
  ["quantity", ["quantity", "qty", "quantity on hand", "total quantity", "number of units", "no of units", "no of items", "on hand", "count", "stock"]],
  ["unit", ["stock unit", "unit of measure", "uom", "unit"]],
  ["site", ["site", "site name", "branch", "campus", "facility", "building", "lab"]],
  ["place", ["room or storage", "room storage", "room", "room name", "room number", "room no", "storage location", "storage", "store room", "place", "current location", "asset location", "location", "cabinet", "area"]],
  ["location", ["spot in the room", "location", "shelf", "bin", "cabinet", "station", "position"]],
  ["person", ["person in charge", "in charge", "custodian", "person responsible", "responsible person", "responsible", "assigned to", "assigned user", "assignee", "issued to", "used by", "current user", "user", "owner", "holder", "keeper", "employee", "employee name", "staff"]],
  ["purchaseDate", ["purchase date", "date purchased", "date of purchase", "purchased on", "purchased", "date bought", "bought", "acquisition date", "date acquired", "date of acquisition", "invoice date"]],
  ["cost", ["price of one", "unit price", "unit cost", "price each", "cost each", "price per unit", "cost per unit", "purchase price", "purchase cost", "acquisition cost", "original cost", "price", "cost"]],
  ["currency", ["currency", "currency code"]],
  ["supplier", ["supplier", "supplier name", "vendor", "vendor name", "purchased from", "bought from", "seller"]],
  ["warrantyEnd", ["warranty end", "warranty end date", "warranty expiry", "warranty expiry date", "warranty expires", "warranty expiration", "warranty expiration date", "warranty until", "warranty date", "warranty"]],
  ["ipAddress", ["ip address", "ip"]],
  ["notes", ["notes", "note", "remarks", "remark", "comments", "comment", "register notes"]],
];

const key = (text: string | null | undefined) => (text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** What a heading may be known as: as written, and without a part in brackets, such as "Unit price (RM)". */
const keysOf = (heading: string | null | undefined) => [...new Set([key(heading), key((heading ?? "").replace(/\([^)]*\)|\[[^\]]*\]/g, " "))])].filter(Boolean);
const KNOWN = new Set(HEADINGS.flatMap(([, names]) => names));

/** Which of the first rows (counted from 0) holds the headings: the one with the most headings that are known. */
export function headingRowOf(rows: (string | null)[][]): number {
  let best = -1;
  let most = 1; // one known word alone proves nothing: "Equipment" may be the title
  rows.slice(0, 30).forEach((row, index) => {
    const known = new Set(row.flatMap(keysOf).filter((name) => KNOWN.has(name))).size;
    if (known > most) {
      most = known;
      best = index;
    }
  });
  if (best >= 0) return best;
  const filled = (least: number) => rows.findIndex((row) => row.filter(Boolean).length >= least);
  return Math.max(0, filled(2) >= 0 ? filled(2) : filled(1));
}

/** Headings of a column that only counts the rows. "S/N" is one of them as often as it is a serial number, so the values decide. */
const COUNTERS = new Set(["", "no", "number", "num", "s n", "sn", "s no", "sr no", "sl no", "bil", "row", "row no", "line", "item", "item no", "index"]);
function countsRows(heading: string | null, values: string[]): boolean {
  if (!COUNTERS.has(key(heading)) || values.length === 0) return false;
  return values.every((value, index) => value === String(index + 1));
}

/** Columns of AssetFlow's own download that it works out for itself. They say nothing a record could be given. */
const WORKED_OUT = ["availability", "lent to", "last verified"];

/** What each column probably is. `rows` are the first rows under the headings; a column they leave empty is left out. */
export function suggestColumns(headings: (string | null)[], rows: (string | null)[][]): ListField[] {
  const values = headings.map((_, column) => rows.map((row) => row[column]).filter((value): value is string => Boolean(value)));
  const names = headings.map(keysOf);
  const own = WORKED_OUT.every((name) => names.some((known) => known.includes(name)));
  const found: (ListField | null)[] = headings.map((heading, column) =>
    values[column]!.length === 0 || countsRows(heading, values[column]!) || (own && names[column]!.some((name) => WORKED_OUT.includes(name))) ? "skip" : null,
  );
  for (const [field, known] of HEADINGS) {
    const column = known.map((name) => names.findIndex((own, index) => found[index] === null && own.includes(name))).find((index) => index >= 0);
    if (column !== undefined) found[column] = field;
  }
  return found.map((field) => field ?? "keep");
}

// ---- values -------------------------------------------------------------------

/** The ways people write "nothing here". */
const PLACEHOLDER = /^(?:[-–—_.]+|n\s*\/\s*a|n\.a\.?|#n\/a|nil|none|null)$/i;

/** A cell as tidy text, or null when it says nothing. */
export function textFrom(value: ListCell): string | null {
  if (value === null || value === undefined) return null;
  // AssetFlow's own files put an apostrophe before text that a spreadsheet would run as a formula.
  const text = typeof value === "object" ? value.date : String(value).replace(/\s+/g, " ").trim().replace(/^'(?=[=+\-@])/, "");
  return !text || PLACEHOLDER.test(text) ? null : text;
}

/** The most assets one downloaded list holds. */
export const EXPORT_LIMIT = 20_000;

export type DateOrder = "dmy" | "mdy";
export const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

/** A date as YYYY-MM-DD, or null when it is not one whole date. `order` says how 4/3/2024 is written in this list. */
export function dateFrom(value: ListCell, order: DateOrder): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return isDate(value.date) ? value.date : null;
  // A date whose cell lost its format shows as the number of days Excel counts, for example 45355.
  const days = typeof value === "number" ? value : /^\d{5}$/.test(value.trim()) ? Number(value) : null;
  if (days !== null) return Number.isInteger(days) && days >= 20_000 && days <= 80_000 ? new Date(Date.UTC(1899, 11, 30 + days)).toISOString().slice(0, 10) : null;
  const text = String(value).trim().replace(/\s+/g, " ").replace(/[T ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?( ?[ap]m|Z)?$/i, "");
  const build = (year: string, month: string | number, day: string) => {
    const date = `${year.length === 2 ? `20${year}` : year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
    return isDate(date) ? date : null;
  };
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (iso) return build(iso[1]!, iso[2]!, iso[3]!);
  const slashed = SLASHED.exec(text);
  if (slashed) return order === "dmy" ? build(slashed[3]!, slashed[2]!, slashed[1]!) : build(slashed[3]!, slashed[1]!, slashed[2]!);
  const dayFirst = /^(\d{1,2})[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4}|\d{2})$/.exec(text);
  if (dayFirst && monthOf(dayFirst[2]!)) return build(dayFirst[3]!, monthOf(dayFirst[2]!), dayFirst[1]!);
  const monthFirst = /^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/.exec(text);
  if (monthFirst && monthOf(monthFirst[1]!)) return build(monthFirst[3]!, monthOf(monthFirst[1]!), monthFirst[2]!);
  return null;
}

/** Whether 4/3/2024 means April or March in these dates. `sure` is false when nothing in the list settles it. */
export function dateOrderOf(values: ListCell[]): { order: DateOrder; sure: boolean } {
  const written = values.filter((value): value is string => typeof value === "string").map((value) => SLASHED.exec(value.trim())).filter((found) => found !== null);
  const dayFirst = written.some((found) => Number(found[1]) > 12);
  const monthFirst = written.some((found) => Number(found[2]) > 12);
  return { order: monthFirst && !dayFirst ? "mdy" : "dmy", sure: written.length === 0 || dayFirst !== monthFirst };
}

/** A price as "389.00", with its currency sign or thousands marks taken off. Null when it cannot be read for certain. */
export function moneyFrom(value: ListCell): string | null {
  if (typeof value === "number") return value >= 0 && value < 1e10 ? value.toFixed(2) : null;
  if (typeof value !== "string") return null;
  const found = /^(?:[A-Za-z]{1,3}\$?|[$€£¥₹₱฿₫₩])?\s*(\d[\d.,' \u00a0]*)\s*(?:[A-Z]{3}|[$€£¥₹₱฿₫₩])?$/.exec(value.trim());
  if (!found) return null;
  let digits = found[1]!.replace(/[' \u00a0]/g, "");
  const comma = digits.lastIndexOf(",");
  const dot = digits.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) digits = comma > dot ? digits.replaceAll(".", "").replace(",", ".") : digits.replaceAll(",", "");
  else if (comma >= 0) digits = /^\d{1,3}(,\d{3})+$/.test(digits) ? digits.replaceAll(",", "") : digits.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(digits)) {
    // 1.299 may be one thousand or one and a bit. Only 1.299.000 can be read one way.
    if (digits.split(".").length < 3) return null;
    digits = digits.replaceAll(".", "");
  }
  return /^\d{1,10}(\.\d{1,2})?$/.test(digits) ? Number(digits).toFixed(2) : null;
}

/** A whole number of units, or null. "24 pcs" is 24; "a few" and 1.5 are not numbers of units. */
export function quantityFrom(value: ListCell): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const found = /^(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.0+)?\s*(?:pcs?|pieces?|units?|nos?|ea|each|sets?)?\.?$/i.exec(value.trim());
  return found ? Number(found[1]!.replaceAll(",", "")) : null;
}

/** Equipment, tool or supply, from the words a list uses for them. */
export function kindFrom(text: string | null): "equipment" | "tool" | "supply" | null {
  const said = key(text);
  if (["equipment", "asset", "device"].includes(said)) return "equipment";
  if (["tool", "tools", "hand tool", "power tool"].includes(said)) return "tool";
  if (["supply", "supplies", "consumable", "consumables", "stock"].includes(said)) return "supply";
  return null;
}

// ---- what the screen and the import say to each other --------------------------

/** One tab of a file, as the matching screen shows it: its first filled rows, and which of them looks like the headings. */
export type ListTab = {
  tab: string;
  /** Rows of the tab that hold anything, the headings included. */
  rowCount: number;
  columnCount: number;
  /** The number of the row that looks like the headings, as the spreadsheet numbers it. */
  headingRow: number;
  /** The first filled rows. `cells[0]` is column A. */
  rows: { row: number; cells: (string | null)[] }[];
};

export type ListKind = "equipment" | "tool" | "supply";
export const NEW_SITE = "new";

export type ListSettings = {
  fileId: string;
  tab: string;
  headingRow: number;
  /** What each column is, by its number (1 is column A). A column that is not named here is left out. */
  columns: Record<string, ListField>;
  /** What a row is when it does not say. */
  kind: ListKind;
  /** The site of every row that names none: one that exists, or a new one. */
  labId: string | null;
  newSite: string | null;
  /** What the words in the Site column stand for: a site, or `NEW_SITE` to add one with that name. */
  sites: Record<string, string>;
  /** Product types chosen by hand for words of the list that match none. */
  types: Record<string, string>;
  currency: string | null;
  dates: DateOrder;
  /** Add a row that has nothing but a name even when its site already has a record of that name. */
  sameName: boolean;
};

export type ListNote = { row: number; item: string; message: string };
export type ListCheck = {
  settings: ListSettings;
  fileName: string;
  /** Set when the dates of the whole list do not bear out the order chosen for them: they show the other one, or nothing settles it. */
  dateDoubt: "other" | "unsure" | null;
  /** Rows under the headings that hold anything. */
  rows: number;
  add: number;
  units: number;
  /** Rows that will be left out, with the reason. At most 300 are listed. */
  skipped: ListNote[];
  skippedCount: number;
  /** How many of those are left out only because the site has a record of that name. */
  sameName: number;
  /** Values that do not fit their field and are kept in the notes instead. At most 100 are listed. */
  notices: ListNote[];
  noticeCount: number;
  sites: { word: string; rows: number; labId: string | null }[];
  newSites: string[];
  /** At most 100 rooms and 100 people are listed; the counts are of all of them. */
  newPlaces: string[];
  newPlaceCount: number;
  newPeople: string[];
  newPeopleCount: number;
  /** The words of the Product type column, those that match nothing first. At most 60 are listed. */
  typeCount: number;
  types: { word: string; rows: number; typeId: string | null; label: string | null }[];
  sample: { row: number; name: string; tag: string | null; assetNumber: string | null; kind: ListKind; quantity: number; unit: string | null; type: string | null; site: string; place: string | null; person: string | null; serial: string | null; purchaseDate: string | null; price: string | null; supplier: string | null; warrantyEnd: string | null; notes: string | null }[];
};
export type ListResult = {
  fileName: string;
  created: number;
  units: number;
  skipped: ListNote[];
  skippedCount: number;
  peopleCreated: string[];
  placesCreated: string[];
  /** Sites the import added. */
  sites: { id: string; code: string; name: string }[];
};
export type ListUndoResult = { removed: number; gone: number; kept: { item: string; reason: string }[]; keptCount: number };
