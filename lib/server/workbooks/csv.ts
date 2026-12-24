/**
 * A .csv file as the same rows and columns a workbook tab gives, so the rest of an import need not know the difference.
 *
 * Files differ by country and program: the separator may be a comma, a semicolon or a tab, and the text may be UTF-8,
 * UTF-16 ("Unicode text") or an older Windows encoding. All are read. Every value stays text; what it means is
 * worked out later, where the person can see it.
 */
import { AppError } from "../errors";
import type { CellValue, Grid } from "./workbook-load";

/** A list of 5,000 rows is well under this. It is read in one go, so it must not hold the program up. */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CELLS = 1_500_000;
const refuse = (message: string) => new AppError(400, "WORKBOOK_REFUSED", message);
const UNREADABLE = "This file could not be read as a .csv file. Open it in Excel, save it as .xlsx and send it again.";

function decode(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.includes(0)) throw refuse(UNREADABLE);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes); // what Excel for Windows writes for "CSV (comma delimited)"
  }
}

/** The separator the first lines use most, counted outside quotes. */
function separatorOf(text: string): string {
  const start = text.slice(0, 20_000).replace(/"(?:[^"]|"")*"/g, "");
  const lines = start.split(/\r\n|\r|\n/).filter((line) => line.trim()).slice(0, 10);
  const score = (mark: string) => lines.filter((line) => line.includes(mark)).length * 1000 + lines.reduce((sum, line) => sum + line.split(mark).length - 1, 0);
  // On a tie the earlier one wins. A decimal comma beside semicolons or tabs is why the comma comes last.
  return ["\t", ";", ","].reduce((best, mark) => (score(mark) > score(best) ? mark : best));
}

/** The name of the one "tab" a .csv file has. */
export const CSV_TAB = "List";

export function readCsv(bytes: Buffer, _name: string): Grid {
  if (bytes.length > MAX_BYTES) throw refuse("This .csv file is too large to read. Split it into files of up to 5,000 rows.");
  let text = decode(bytes).replace(/^\ufeff/, "");
  // Excel's own way of naming the separator, on a line of its own.
  const named = /^sep=(.)\r?\n/i.exec(text);
  if (named) text = text.slice(named[0].length);
  const separator = named?.[1] ?? separatorOf(text);

  const rows = new Map<number, Map<number, CellValue>>();
  let number = 1;
  let column = 1;
  let field = "";
  let cells = 0;
  const endField = () => {
    const value = field.replace(/\s+/g, " ").trim();
    if (value) {
      if (++cells > MAX_CELLS) throw refuse("This .csv file has too many filled cells. Split it into smaller files.");
      if (!rows.has(number)) rows.set(number, new Map());
      rows.get(number)!.set(column, value.slice(0, 2000));
    }
    field = "";
    column++;
  };
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (char === '"' && field.trim() === "") {
      // A quote opens a quoted value only at its start: 24" monitor is a value with an inch mark in it.
      field = "";
      let lines = 0;
      for (at++; at < text.length; at++) {
        if (text[at] === "\n") lines++;
        if (text[at] !== '"') field += text[at];
        else if (text[at + 1] === '"') field += text[at++];
        else break;
      }
      // A mark that was never meant to open anything runs on over the rows below it, to the end or to the next mark.
      // Those rows would be gone without a word, so the file is refused and the row named.
      const next = /^[ \u00a0]*(.|\r|\n)?/.exec(text.slice(at + 1, at + 50))![1];
      if (at >= text.length || (lines > 0 && next !== undefined && next !== separator && next !== "\r" && next !== "\n"))
        throw refuse(`Row ${number} has a quotation mark (") that is not closed, so the rows after it cannot be told apart. Correct it, or open the file in Excel and save it as .xlsx.`);
    } else if (char === separator) endField();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      endField();
      number++;
      column = 1;
    } else field += char;
  }
  endField();
  return { name: CSV_TAB, rows, aliases: new Set(), lastRow: Math.max(0, ...[...rows.keys()].slice(-1)) };
}
