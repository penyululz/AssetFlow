/** S05: the limit on a workbook row's note is exact, said when passed, and never costs the row its origin. */
import ExcelJS from "exceljs";
import { expect, test } from "vitest";
import { NOTE_LIMIT, readWorkbook } from "../../lib/server/workbooks/workbook";
import { groupOf } from "../../lib/server/workbooks/workbook-import";

async function weekWith(remarks: string[]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("WEEK 2026-10-09");
  sheet.getCell("A1").value = "Week ending";
  sheet.getCell("B1").value = "09/10/2026";
  sheet.getRow(4).values = ["Room", "Equipment / item", "Quantity", "Condition", "Remarks"];
  remarks.forEach((text, index) => (sheet.getRow(5 + index).values = ["Physics Lab", `Item ${index}`, 1, "Working", text]));
  return readWorkbook(Buffer.from(await book.xlsx.writeBuffer()));
}
// "Remarks: " + text + "." is the note
const remarkOf = (noteLength: number) => "x".repeat(noteLength - "Remarks: .".length);

test("a note of exactly the limit is kept whole; one character more is cut and reported", async () => {
  const book = await weekWith([remarkOf(NOTE_LIMIT - 1), remarkOf(NOTE_LIMIT), remarkOf(NOTE_LIMIT + 1)]);
  const rows = book.weeks[0]!.rows;
  expect(rows.map((row) => row.note.length)).toEqual([NOTE_LIMIT - 1, NOTE_LIMIT, NOTE_LIMIT]);
  expect(rows[1]!.note.endsWith("x.")).toBe(true);
  expect(rows[2]!.note.endsWith("…")).toBe(true);
  const said = book.problems.filter((problem) => /kept as a note of at most/.test(problem.message));
  expect(said).toHaveLength(1);
  expect(said[0]).toMatchObject({ sheet: "WEEK 2026-10-09", row: 7 });
  expect(said[0]!.message).toContain(`hold ${NOTE_LIMIT + 1} characters`);
  expect(book.weeks[0]!.skipped).toBe(0); // the row is still imported
});

test("a long file name or preparer gives way; the tab, row, date and the row's own note do not", () => {
  const entry = { row: 4321, room: "Physics Lab", item: "Microscope", quantity: 1, presence: "present" as const, condition: "working" as const, note: `Remarks: ${"y".repeat(NOTE_LIMIT - 10)}.`, dateChecked: "2026-10-08" };
  const note = groupOf(entry, `${"A very long workbook name ".repeat(12)}.xlsx`, "WEEK 2026-10-09 (Physics)", "A Person With A Remarkably Long Name Indeed").note;
  expect(note.length).toBeLessThanOrEqual(500);
  expect(note).toContain("tab WEEK 2026-10-09 (Physics), row 4321; checked 2026-10-08");
  expect(note.endsWith(entry.note)).toBe(true);
  // an ordinary one is untouched
  expect(groupOf({ ...entry, note: "Remarks: fine." }, "weekly.xlsx", "WEEK 2026-10-09", "sam").note).toBe('Imported from "weekly.xlsx", tab WEEK 2026-10-09, row 4321; checked 2026-10-08 by sam. Remarks: fine.');
});