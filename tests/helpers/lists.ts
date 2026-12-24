import ExcelJS from "exceljs";
import { suggestColumns, type ListField, type ListSettings, type ListTab } from "@/lib/domain/asset-list";

type Value = string | number | Date | null;
/** A plain workbook with one tab, as somebody's own list might be. */
export async function listBook(rows: Value[][], tab = "Sheet1"): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(tab);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** What the matching screen sends when every suggestion is taken as it stands. */
export function takeSuggestions(fileId: string, tab: ListTab, chosen: Partial<ListSettings> = {}): ListSettings {
  const at = tab.rows.findIndex((row) => row.row === tab.headingRow);
  const fields = suggestColumns(tab.rows[at]!.cells, tab.rows.slice(at + 1).map((row) => row.cells));
  return {
    fileId, tab: tab.tab, headingRow: tab.headingRow, columns: Object.fromEntries(fields.map((field, index) => [String(index + 1), field as ListField])),
    kind: "equipment", labId: null, newSite: null, sites: {}, types: {}, currency: "MYR", dates: "dmy", sameName: false, ...chosen,
  };
}
