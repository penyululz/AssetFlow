/**
 * Opening an .xlsx file sent by a person, without trusting it.
 *
 * An .xlsx file is a ZIP archive, and a small one can unpack into something enormous. So, away from the
 * thread that serves requests, in a worker thread:
 *  1. the archive's structure is checked strictly: one directory, exactly where its end record says, holding
 *     exactly the number of entries it says, each pointing at a matching local entry. Anything a lenient
 *     reader would "repair" is refused, so what is measured here is what the spreadsheet library will read;
 *  2. every entry is actually unpacked against a running limit (the sizes written in the archive are not believed);
 *  3. only then is the workbook opened, and only plain cell values come back.
 *
 * What this does and does not guarantee: the limits bound the archive's unpacked size, the number of cells
 * and the time taken, and the worker has a ceiling on its JavaScript heap. A worker thread is not a separate
 * process: memory held outside that heap (buffers) is bounded by the unpacked-size limit, not by the ceiling,
 * and a fault in the worker is still a fault in the host's process.
 */
import { inflateRawSync } from "node:zlib";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { AppError } from "../errors";

export type CellValue = string | number | { date: string };
/**
 * One sheet as plain values: only rows and cells that hold something. A merged cell's value is given in
 * every cell it covers (as a spreadsheet shows it); `aliases` says which of those are not the cell that
 * actually holds the value.
 */
export type Grid = { name: string; rows: Map<number, Map<number, CellValue>>; aliases: Set<string>; lastRow: number };
export const cellKey = (row: number, column: number) => `${row}:${column}`;

export const LIMITS = { maxEntries: 2000, maxSheets: 100, maxExpandedBytes: 100 * 1024 * 1024, maxCells: 1_500_000, timeoutMs: 30_000, workerMemoryMb: 512 };
type Limits = typeof LIMITS;

const refuse = (message: string) => new AppError(400, "WORKBOOK_REFUSED", message);
const MESSAGES = {
  NOT_A_WORKBOOK: "This file could not be read as an Excel workbook. Save it again as .xlsx and send it again.",
  ZIP64: "This workbook is in a format for very large files, which is not supported. Split it into smaller workbooks.",
  TOO_MANY_PARTS: "This workbook has too many parts to be read safely. Split it into smaller workbooks.",
  ENCRYPTED: "This workbook is password-protected. Remove the password and send it again.",
  TOO_BIG: (limits: Limits) => `This workbook unpacks to more than ${limits.maxExpandedBytes / 1024 / 1024} MB, which is too large to read safely. Remove pictures or split it into smaller workbooks.`,
  TOO_MANY_SHEETS: (limits: Limits) => `This workbook has more than ${limits.maxSheets} tabs. Split it into smaller workbooks.`,
  TOO_MANY_CELLS: (limits: Limits) => `This workbook has more than ${limits.maxCells.toLocaleString("en-GB")} filled cells. Split it into smaller workbooks.`,
  TOO_SLOW: "This workbook took too long to read. Remove unused tabs and formatting, or split it into smaller workbooks.",
  TOO_LARGE: "This workbook is too large to read safely. Split it into smaller workbooks.",
};
type Code = keyof typeof MESSAGES;
const messageOf = (code: string, limits: Limits) => {
  const found = MESSAGES[code as Code] ?? MESSAGES.NOT_A_WORKBOOK;
  return typeof found === "function" ? found(limits) : found;
};

type Inspected = { entries: number; sheets: number; expandedBytes: number } | { error: Code };

/**
 * Checks the archive's structure and unpacks every entry against the limits.
 * It refers to nothing outside its own arguments, because its source is also run inside the worker thread.
 */
function inspectCore(bytes: Buffer, limits: { maxEntries: number; maxSheets: number; maxExpandedBytes: number }, inflate: (data: Buffer, options: { maxOutputLength: number }) => Buffer): Inspected {
  const bad = { error: "NOT_A_WORKBOOK" as const };
  // The end record is the last thing in the file, followed only by a comment of the length it states.
  let end = -1;
  for (let at = bytes.length - 22; at >= 0 && at >= bytes.length - 22 - 65535; at--) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) {
      end = at;
      break;
    }
  }
  if (end < 0) return bad;
  // The spreadsheet library takes the LAST end-record signature in the file, whatever follows it. If that is not
  // the record chosen here (one hidden in a comment, say), the two would read different directories: refused.
  if (bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) !== end) return bad;
  const count = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  const directory = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directory === 0xffffffff) return { error: "ZIP64" };
  if (end >= 20 && bytes.readUInt32LE(end - 20) === 0x07064b50) return { error: "ZIP64" };
  // One disk, and the directory ends exactly where the end record begins: no gap in which entries could hide.
  if (bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0 || bytes.readUInt16LE(end + 8) !== count) return bad;
  if (directory + directorySize !== end) return bad;
  if (count > limits.maxEntries) return { error: "TOO_MANY_PARTS" };

  let at = directory;
  let seen = 0;
  let expanded = 0;
  let sheets = 0;
  const names: Record<string, true> = {};
  // Every record in the directory is walked, whatever number the end record gave; then the two must agree.
  while (at < end) {
    if (++seen > limits.maxEntries) return { error: "TOO_MANY_PARTS" };
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) return bad;
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end || bytes.readUInt16LE(at + 34) !== 0) return bad;
    if (packed === 0xffffffff || local === 0xffffffff) return { error: "ZIP64" };
    if (flags & 1) return { error: "ENCRYPTED" };
    const name = bytes.toString("latin1", at + 46, at + 46 + nameLength);
    if (names[name]) return bad; // the same name twice: readers disagree about which one counts
    names[name] = true;
    // Names a reader might rewrite before using them (a leading slash, backslashes, parent folders, or a second
    // name carried in the "Unicode path" extra field) are refused, so the name counted here is the name used.
    if (name.charAt(0) === "/" || name.indexOf("\\") >= 0 || name.indexOf("..") >= 0) return bad;
    for (let extra = at + 46 + nameLength; extra + 4 <= at + 46 + nameLength + extraLength; extra += 4 + bytes.readUInt16LE(extra + 2)) {
      if (bytes.readUInt16LE(extra) === 0x7075) return bad;
    }
    // The local entry must be before the directory, and say the same thing about itself as the directory does.
    if (local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50) return bad;
    const localNameLength = bytes.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + bytes.readUInt16LE(local + 28);
    if (bytes.readUInt16LE(local + 8) !== method || localNameLength !== nameLength || bytes.toString("latin1", local + 30, local + 30 + localNameLength) !== name) return bad;
    if (start + packed > directory) return bad;
    let size;
    if (method === 0) size = packed;
    else if (method === 8) {
      try {
        // Unpacked for real, and stopped as soon as it would pass what is left of the allowance.
        size = inflate(bytes.subarray(start, start + packed), { maxOutputLength: limits.maxExpandedBytes - expanded + 1 }).length;
      } catch (error) {
        if (error && (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return { error: "TOO_BIG" };
        return bad;
      }
    } else return bad;
    expanded += size;
    if (expanded > limits.maxExpandedBytes) return { error: "TOO_BIG" };
    if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) sheets++;
    at = next;
  }
  if (at !== end || seen !== count) return bad;
  if (sheets > limits.maxSheets) return { error: "TOO_MANY_SHEETS" };
  return { entries: count, sheets, expandedBytes: expanded };
}

/** The same inspection on the calling thread. For tests and tools; reading a workbook for import does it in the worker. */
export function inspectArchive(bytes: Buffer, limits: Limits = LIMITS): { entries: number; sheets: number; expandedBytes: number } {
  const found = inspectCore(bytes, limits, inflateRawSync);
  if ("error" in found) throw refuse(messageOf(found.error, limits));
  return found;
}

/** Runs in the worker thread. Plain JavaScript: it inspects the archive, opens the workbook and sends back nothing but values. */
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const { inflateRawSync } = require("node:zlib");
const inspect = (${inspectCore.toString()});
const plain = (value) => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : { date: value.toISOString().slice(0, 10) };
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") { const text = value.replace(/\\s+/g, " ").trim(); return text ? text.slice(0, 2000) : null; }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    if (value.richText) return plain(value.richText.map((part) => part.text).join(""));
    if (value.error) return null;
    if ("result" in value) return plain(value.result === undefined ? null : value.result);
    if (value.formula || value.sharedFormula) return null;
    if (typeof value.text === "string") return plain(value.text);
  }
  return null;
};
(async () => {
  const bytes = Buffer.from(workerData.bytes);
  const checked = inspect(bytes, workerData.limits, inflateRawSync);
  if (checked.error) return parentPort.postMessage({ error: checked.error });
  const ExcelJS = createRequire(workerData.root)("exceljs");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  if (book.worksheets.length > workerData.limits.maxSheets) return parentPort.postMessage({ error: "TOO_MANY_SHEETS" });
  let cells = 0;
  const sheets = [];
  for (const sheet of book.worksheets) {
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row, number) => {
      const found = [];
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        // A cell inside a merged block reads as the block's value, as it does on screen. It is marked, so a
        // reader can tell the cell that holds a value from the cells that merely show it.
        const value = plain(cell.value);
        if (value === null) return;
        if (++cells > workerData.limits.maxCells) throw new Error("TOO_MANY_CELLS");
        found.push(cell.master !== cell ? [column, value, 1] : [column, value]);
      });
      if (found.length) rows.push([number, found]);
    });
    sheets.push({ name: sheet.name, rows });
  }
  parentPort.postMessage({ sheets });
})().catch((error) => parentPort.postMessage({ error: String((error && error.message) || error) }));
`;

type Sent = { sheets?: { name: string; rows: [number, [number, CellValue, 1?][]][] }[]; error?: string };

/** The sheets of a workbook as plain values. Throws an AppError with a reason a person can act on if the file cannot be read within the limits. */
export async function loadGrids(bytes: Buffer, limits: Limits = LIMITS): Promise<Grid[]> {
  const sent = await new Promise<Sent>((resolve, reject) => {
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { bytes: new Uint8Array(bytes), root: path.join(process.cwd(), "package.json"), limits },
      resourceLimits: { maxOldGenerationSizeMb: limits.workerMemoryMb },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(refuse(MESSAGES.TOO_SLOW));
    }, limits.timeoutMs);
    worker.once("message", (message: Sent) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(message);
    });
    worker.once("error", (error: { code?: string }) => {
      clearTimeout(timer);
      reject(refuse(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? MESSAGES.TOO_LARGE : MESSAGES.NOT_A_WORKBOOK));
    });
  });
  if (sent.error || !sent.sheets) throw refuse(messageOf(sent.error ?? "NOT_A_WORKBOOK", limits));
  return sent.sheets.map((sheet) => {
    const aliases = new Set<string>();
    const rows = new Map<number, Map<number, CellValue>>();
    for (const [number, cells] of sheet.rows) {
      const row = new Map<number, CellValue>();
      for (const [column, value, alias] of cells) {
        row.set(column, value);
        if (alias) aliases.add(cellKey(number, column));
      }
      rows.set(number, row);
    }
    return { name: sheet.name, rows, aliases, lastRow: sheet.rows.reduce((last, [number]) => Math.max(last, number), 0) };
  });
}
