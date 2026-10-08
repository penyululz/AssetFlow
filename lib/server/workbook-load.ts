/**
 * Opening an .xlsx file sent by a person, without trusting it.
 *
 * An .xlsx file is a ZIP archive, and a small one can unpack into something enormous. So before the
 * spreadsheet library sees it:
 *  1. the archive is walked entry by entry and every entry is actually unpacked against a running limit
 *     (the sizes written in the archive are not believed);
 *  2. the workbook is then opened in a separate worker thread with its own memory ceiling and a time limit,
 *     and only plain cell values come back.
 * If any limit is passed the file is refused with a reason; the host carries on.
 */
import { inflateRawSync } from "node:zlib";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { AppError } from "./errors";

export type CellValue = string | number | { date: string };
/** One sheet as plain values: only rows and cells that hold something, with merged cells given once. */
export type Grid = { name: string; rows: Map<number, Map<number, CellValue>>; lastRow: number };

export const LIMITS = { maxEntries: 2000, maxSheets: 100, maxExpandedBytes: 100 * 1024 * 1024, maxCells: 1_500_000, timeoutMs: 30_000, workerMemoryMb: 512 };

const refuse = (message: string) => new AppError(400, "WORKBOOK_REFUSED", message);
const NOT_A_WORKBOOK = "This file could not be read as an Excel workbook. Save it again as .xlsx and send it again.";

/** Walks the archive and unpacks every entry against the limits. Throws if it is not a plain ZIP or is too large when unpacked. */
export function inspectArchive(bytes: Buffer, limits = LIMITS): { entries: number; sheets: number; expandedBytes: number } {
  // The directory of a ZIP is at its end.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65_535); at--) {
    if (bytes.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw refuse(NOT_A_WORKBOOK);
  const count = bytes.readUInt16LE(end + 10);
  const directory = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || directory === 0xffffffff) throw refuse("This workbook is in a format for very large files, which is not supported. Split it into smaller workbooks.");
  if (count > limits.maxEntries) throw refuse("This workbook has too many parts to be read safely. Split it into smaller workbooks.");
  let at = directory;
  let expanded = 0;
  let sheets = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw refuse(NOT_A_WORKBOOK);
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    if (flags & 1) throw refuse("This workbook is password-protected. Remove the password and send it again.");
    if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50) throw refuse(NOT_A_WORKBOOK);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (start + packed > bytes.length) throw refuse(NOT_A_WORKBOOK);
    let size: number;
    if (method === 0) size = packed;
    else if (method === 8) {
      try {
        // Unpacked for real, and stopped as soon as it would pass what is left of the allowance.
        size = inflateRawSync(bytes.subarray(start, start + packed), { maxOutputLength: limits.maxExpandedBytes - expanded + 1 }).length;
      } catch (error) {
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") size = limits.maxExpandedBytes + 1;
        else throw refuse(NOT_A_WORKBOOK);
      }
    } else throw refuse(NOT_A_WORKBOOK);
    expanded += size;
    if (expanded > limits.maxExpandedBytes) throw refuse(`This workbook unpacks to more than ${limits.maxExpandedBytes / 1024 / 1024} MB, which is too large to read safely. Remove pictures or split it into smaller workbooks.`);
    if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) sheets++;
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (sheets > limits.maxSheets) throw refuse(`This workbook has more than ${limits.maxSheets} tabs. Split it into smaller workbooks.`);
  return { entries: count, sheets, expandedBytes: expanded };
}

/** Runs in the worker thread. Plain JavaScript: it opens the workbook and sends back nothing but values. */
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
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
  const ExcelJS = createRequire(workerData.root)("exceljs");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(workerData.bytes));
  let cells = 0;
  const sheets = [];
  for (const sheet of book.worksheets) {
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row, number) => {
      const found = [];
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        if (cell.master !== cell) return;
        const value = plain(cell.value);
        if (value === null) return;
        if (++cells > workerData.maxCells) throw new Error("TOO_MANY_CELLS");
        found.push([column, value]);
      });
      if (found.length) rows.push([number, found]);
    });
    sheets.push({ name: sheet.name, rows });
  }
  parentPort.postMessage({ sheets });
})().catch((error) => parentPort.postMessage({ error: String((error && error.message) || error) }));
`;

type Sent = { sheets?: { name: string; rows: [number, [number, CellValue][]][] }[]; error?: string };

/** The sheets of a workbook as plain values. Throws an AppError with a reason a person can act on if the file cannot be read within the limits. */
export async function loadGrids(bytes: Buffer, limits = LIMITS): Promise<Grid[]> {
  inspectArchive(bytes, limits);
  const sent = await new Promise<Sent>((resolve, reject) => {
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { bytes: new Uint8Array(bytes), root: path.join(process.cwd(), "package.json"), maxCells: limits.maxCells },
      resourceLimits: { maxOldGenerationSizeMb: limits.workerMemoryMb },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(refuse("This workbook took too long to read. Remove unused tabs and formatting, or split it into smaller workbooks."));
    }, limits.timeoutMs);
    worker.once("message", (message: Sent) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(message);
    });
    worker.once("error", (error: { code?: string }) => {
      clearTimeout(timer);
      reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? refuse("This workbook is too large to read safely. Split it into smaller workbooks.") : refuse(NOT_A_WORKBOOK));
    });
  });
  if (sent.error === "TOO_MANY_CELLS") throw refuse(`This workbook has more than ${limits.maxCells.toLocaleString("en-GB")} filled cells. Split it into smaller workbooks.`);
  if (sent.error || !sent.sheets) throw refuse(NOT_A_WORKBOOK);
  return sent.sheets.map((sheet) => ({
    name: sheet.name,
    rows: new Map(sheet.rows.map(([number, cells]) => [number, new Map(cells)])),
    lastRow: sheet.rows.reduce((last, [number]) => Math.max(last, number), 0),
  }));
}
