/**
 * The list of assets as a file: everything each record says, for the assets the screen's filters show.
 *
 * The headings are ones the import recognises (lib/domain/asset-list.ts), so a file downloaded here can be imported
 * into another copy of AssetFlow as it is. Columns AssetFlow works out for itself come last, and an import leaves them out.
 * A test holds the two together.
 */
import { sql } from "drizzle-orm";
import { EXPORT_LIMIT } from "@/lib/domain/asset-list";
import { availabilityWord, deriveAvailability } from "@/lib/domain/availability";
import { WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";
import type { Actor } from "../auth";
import { rows, snapshot, type Db } from "../db";
import { addSheet, safeCell } from "../reports/export";
import type { LabScope } from "../sites/labs";
import { allItems, type FullItem, type InventoryQuery } from "./inventory";

type Column = { header: string; width: number; /** How the value is kept in Excel. */ as?: "date" | "number"; of: (item: FullItem) => string | number | null };

const KIND = { equipment: "Equipment", tool: "Tool", supply: "Supply" };
const LIFECYCLE = { active: "", retired: "Retired", disposed: "Disposed", lost: "Written off as lost" };
const FUNCTIONAL: Record<string, string> = {
  "functional_condition.working": "working", "functional_condition.partially_working": "partly working",
  "functional_condition.intermittent": "intermittent", "functional_condition.not_working": "not working",
};
/** The current condition in words, with the day it was seen. Empty when nobody has looked. */
function conditionOf(item: FullItem): string {
  if (!item.condition) return "";
  const counts = new Map<string, number>();
  for (const group of item.condition.groups) {
    const word = FUNCTIONAL[group.functionalKey ?? ""] ?? "not established";
    counts.set(word, (counts.get(word) ?? 0) + group.quantity);
  }
  const said = counts.size === 1 ? [...counts.keys()][0]! : [...counts].map(([word, count]) => `${count} ${word}`).join(", ");
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}, seen ${item.condition.at.slice(0, 10)}${item.condition.matchesPool ? "" : ", before the number of units changed"}`;
}
const availabilityOf = (item: FullItem) =>
  item.tracking === "stock" ? "" : availabilityWord(deriveAvailability({ ...item, inStorage: item.place?.storage, matchesPool: item.condition?.matchesPool, groups: item.condition?.groups ?? null }), item);

export const EXPORT_COLUMNS: Column[] = [
  { header: "Asset tag", width: 18, of: (item) => item.tag },
  { header: "Item name", width: 34, of: (item) => item.name },
  { header: "Kind", width: 12, of: (item) => KIND[item.kind] },
  { header: "Product type", width: 20, of: (item) => item.productType },
  { header: "Brand", width: 16, of: (item) => item.brand },
  { header: "Model", width: 20, of: (item) => item.model },
  { header: "Serial number", width: 20, of: (item) => item.serial },
  { header: "Asset number", width: 18, of: (item) => item.assetNumber },
  { header: "Quantity", width: 10, as: "number", of: (item) => item.quantity },
  { header: "Unit", width: 10, of: (item) => item.stockUnit },
  { header: "Site", width: 20, of: (item) => item.labName },
  { header: "Room or storage", width: 26, of: (item) => item.place?.path ?? (item.wholeSite ? WHOLE_SITE_LABEL : null) },
  { header: "Spot in the room", width: 16, of: (item) => item.location },
  { header: "Person in charge", width: 22, of: (item) => item.person?.name ?? null },
  { header: "Purchase date", width: 14, as: "date", of: (item) => item.purchaseDate },
  { header: "Price of one", width: 13, as: "number", of: (item) => (item.unitCostMinor === null ? null : item.unitCostMinor / 100) },
  { header: "Currency", width: 10, of: (item) => item.currency },
  { header: "Supplier", width: 20, of: (item) => item.supplier },
  { header: "Warranty end", width: 14, as: "date", of: (item) => item.warrantyEnd },
  { header: "IP address", width: 16, of: (item) => item.ipAddress },
  { header: "Notes", width: 40, of: (item) => item.notes },
  { header: "Out of use", width: 18, of: (item) => [LIFECYCLE[item.lifecycle] + (item.retireReason ? `: ${item.retireReason}` : ""), item.archived ? "Archived" : ""].filter(Boolean).join(", ") },
  { header: "Condition", width: 26, of: conditionOf },
  { header: "Availability", width: 18, of: availabilityOf },
  { header: "Lent to", width: 22, of: (item) => item.lentTo },
  { header: "Last verified", width: 14, as: "date", of: (item) => item.lastVerifiedAt },
];

/** A column for each custom field that any of these assets answers, under its own label. */
async function customColumns(db: Db, items: FullItem[]): Promise<Column[]> {
  const answered = new Set(items.flatMap((item) => Object.keys(item.custom ?? {})));
  if (answered.size === 0) return [];
  const fields = rows<{ id: string; label: string; kind: string }>(await db.execute(sql`select id, label, kind from custom_fields where archived_at is null order by sort_order, lower(label)`));
  return fields.filter((field) => answered.has(field.id)).map((field) => ({
    header: field.label, width: 20, as: field.kind === "date" ? "date" as const : undefined,
    of: (item) => { const value = item.custom?.[field.id] ?? null; return field.kind === "yes_no" && value ? (value === "yes" ? "Yes" : "No") : value; },
  }));
}

/** The file. Everything in it is read at one moment, so no asset is in it twice or half changed. */
export async function exportInventory(db: Db, _actor: Actor, query: InventoryQuery, format: "xlsx" | "csv", allowed: LabScope = "all"): Promise<Buffer> {
  const { items, columns } = await snapshot(db, async (tx) => {
    const found = await allItems(tx as Db, query, EXPORT_LIMIT, allowed);
    return { items: found, columns: [...EXPORT_COLUMNS, ...(await customColumns(tx as Db, found))] };
  });
  if (format === "csv") {
    const cell = (value: string | number | null) => `"${String(safeCell(value)).replaceAll('"', '""')}"`;
    const price = (column: Column, item: FullItem) => (column.header === "Price of one" && item.unitCostMinor !== null ? (item.unitCostMinor / 100).toFixed(2) : column.of(item));
    const lines = [columns.map((column) => cell(column.header)), ...items.map((item) => columns.map((column) => cell(price(column, item))))];
    // The mark at the start is how Excel knows the file is UTF-8, so names keep their accents.
    return Buffer.from(`\ufeff${lines.map((line) => line.join(",")).join("\r\n")}\r\n`, "utf8");
  }
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  book.creator = "AssetFlow";
  const sheet = addSheet(book, "Assets", columns.map((column, index) => ({ header: column.header, key: `c${index}`, width: column.width, numeric: column.as === "number" })),
    items.map((item) => Object.fromEntries(columns.map((column, index) => [`c${index}`, column.of(item)]))));
  // Dates as dates, so they can be sorted and counted.
  columns.forEach((column, index) => {
    if (column.header === "Price of one") sheet.getColumn(index + 1).numFmt = "#,##0.00";
    if (column.as !== "date") return;
    sheet.getColumn(index + 1).numFmt = "dd/mm/yyyy";
    items.forEach((item, row) => {
      const value = column.of(item);
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) sheet.getCell(row + 2, index + 1).value = new Date(`${value}T00:00:00Z`);
    });
  });
  sheet.views = [{ state: "frozen", ySplit: 1, xSplit: 2 }];
  return Buffer.from(await book.xlsx.writeBuffer());
}
