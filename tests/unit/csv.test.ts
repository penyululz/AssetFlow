/** A .csv file as Excel, Google Sheets and other programs write it, read into the same rows as a workbook tab. */
import { describe, expect, test } from "vitest";
import { readCsv } from "@/lib/server/workbooks/csv";

const rows = (bytes: Buffer | string) => {
  const grid = readCsv(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, "utf8"), "list.csv");
  return [...grid.rows].map(([number, row]) => [number, ...[...row].map(([column, value]) => `${column}=${value}`)]);
};

describe("a .csv file", () => {
  test("commas, quotes, a line break inside quotes and a doubled quote", () => {
    expect(rows('Name,Note\r\n"Drill, cordless","says ""hot""\nand more"\r\n')).toEqual([[1, "1=Name", "2=Note"], [2, "1=Drill, cordless", '2=says "hot" and more']]);
  });
  test("semicolons and tabs, as Excel writes in many countries", () => {
    expect(rows("Name;Price\nLaptop;4.200,00\n")).toEqual([[1, "1=Name", "2=Price"], [2, "1=Laptop", "2=4.200,00"]]);
    expect(rows("Name\tQty\nLaptop\t1\n")).toEqual([[1, "1=Name", "2=Qty"], [2, "1=Laptop", "2=1"]]);
    expect(rows("sep=;\nName;Qty\nLaptop;1")).toEqual([[1, "1=Name", "2=Qty"], [2, "1=Laptop", "2=1"]]);
  });
  test("an inch mark in the middle of a value does not swallow the rest of the file", () => {
    expect(rows('Name,Qty\n24" monitor,2\nMouse,3\n')).toEqual([[1, "1=Name", "2=Qty"], [2, '1=24" monitor', "2=2"], [3, "1=Mouse", "2=3"]]);
  });
  test("a byte order mark, UTF-16 and older Windows text", () => {
    expect(rows(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Näme,Qty\nBüro,1")]))[0]).toEqual([1, "1=Näme", "2=Qty"]);
    expect(rows(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Name\tQty\nBüro\t1", "utf16le")]))[1]).toEqual([2, "1=Büro", "2=1"]);
    expect(rows(Buffer.from([0x4e, 0x61, 0x6d, 0x65, 0x2c, 0x51, 0x0a, 0x42, 0xfc, 0x72, 0x6f, 0x2c, 0x31]))[1]).toEqual([2, "1=Büro", "2=1"]);
  });
  test("empty lines are skipped but still counted, so a row number is the line people see", () => {
    expect(rows("Name,Qty\n\nLaptop,1\n,,\n").map(([number]) => number)).toEqual([1, 3]);
  });
  test("something that is not text is refused with a reason", () => {
    expect(() => readCsv(Buffer.from([0, 1, 2, 3, 0, 0, 9]), "x.csv")).toThrow(/could not be read as a \.csv/);
    expect(() => readCsv(Buffer.alloc(6 * 1024 * 1024, 65), "x.csv")).toThrow(/too large/);
  });
  test("a quote that is never closed is refused with its row, so the rows after it are not lost without a word", () => {
    expect(() => rows('Name,Qty\nMouse,3\n"24in monitor,2\nLaptop,1\n')).toThrow(/^Row 3 has a quotation mark/);
    // The next quoted value closes it, in the wrong place.
    expect(() => rows('Name,Qty\n"24in monitor,2\n"Drill, cordless",1\n')).toThrow(/^Row 2 has a quotation mark/);
  });
});
