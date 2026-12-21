import type {} from "pdfkit";
import { sql } from "drizzle-orm";
import { QR_QUIET_ZONE, qrMatrix } from "@/lib/domain/qr";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { inScope, type LabScope } from "../sites/labs";
import { notFound, validation } from "../errors";
import { listPlaces } from "../sites/places";
import { isUuid } from "../query-helpers";

const PT = 72 / 25.4;
const mm = (value: number) => value * PT;

/** The A4 sheet of 24: 3 columns by 8 rows of 63.5 x 33.9 mm labels. */
const LEFT = 7.25;
const TOP = 12.9;
const WIDTH = 63.5;
const HEIGHT = 33.9;
const COLUMN_PITCH = WIDTH + 2.5;
const PADDING = 2;
const QR_SIZE = 25;
export const LABELS_PER_SHEET = 24;
export const MAX_LABELS = 500;

export type LabelData = { tag: string; name: string; assetNumber: string | null; siteCode: string; placePath: string | null };

/** Where label `position` (1 to 24, left to right and then top to bottom) sits on the sheet, in points from the top left. */
export function labelSlot(position: number): { x: number; y: number; width: number; height: number } {
  const index = position - 1;
  return { x: mm(LEFT + (index % 3) * COLUMN_PITCH), y: mm(TOP + Math.floor(index / 3) * HEIGHT), width: mm(WIDTH), height: mm(HEIGHT) };
}

/** The first slot to print in, from the query; a missing value means the top left. */
export function parseStart(raw: string | null | undefined): number {
  if (raw == null || raw === "") return 1;
  const start = Number(raw);
  if (!Number.isInteger(start) || start < 1 || start > LABELS_PER_SHEET) throw validation([{ path: "start", message: "Choose a start position from 1 to 24." }]);
  return start;
}

const TOO_MANY = "Choose 500 items or fewer for one sheet run.";

function drawLabel(doc: PDFKit.PDFDocument, label: LabelData, position: number) {
  const slot = labelSlot(position);
  const matrix = qrMatrix(label.tag);
  const cells = matrix.length + QR_QUIET_ZONE * 2;
  const unit = mm(QR_SIZE) / cells;
  const qrX = slot.x + mm(PADDING);
  const qrY = slot.y + mm(PADDING);
  doc.fillColor("#000000");
  matrix.forEach((line, r) =>
    line.forEach((dark, c) => {
      if (dark) doc.rect(qrX + (c + QR_QUIET_ZONE) * unit, qrY + (r + QR_QUIET_ZONE) * unit, unit + 0.05, unit + 0.05).fill();
    }),
  );
  const textX = qrX + mm(QR_SIZE + PADDING);
  const textWidth = slot.x + slot.width - mm(PADDING) - textX;
  const bottom = slot.y + slot.height - mm(PADDING);
  let y = slot.y + mm(PADDING);
  // The tag is never cut: it gets smaller until it fits on two lines.
  let size = 11;
  doc.font("Helvetica-Bold");
  while (size > 5 && doc.fontSize(size).heightOfString(label.tag, { width: textWidth }) > size * 1.25 * 2) size -= 0.5;
  doc.fontSize(size).text(label.tag, textX, y, { width: textWidth });
  y += doc.heightOfString(label.tag, { width: textWidth }) + 2;
  doc.font("Helvetica").fontSize(8);
  const nameHeight = Math.min(doc.heightOfString(label.name, { width: textWidth }), 8 * 1.2 * 2 + 1);
  // The name stops at the label's inner bottom edge, whatever the tag took.
  const nameRoom = Math.min(8 * 1.2 * 2, bottom - y);
  if (nameRoom >= 8 * 1.2) doc.text(label.name, textX, y, { width: textWidth, height: nameRoom, ellipsis: "…" });
  y += Math.min(nameHeight, Math.max(nameRoom, 0)) + 2;
  if (label.assetNumber && y + 10 <= bottom) {
    doc.fontSize(8).text(label.assetNumber, textX, y, { width: textWidth, height: 10, ellipsis: "…", lineBreak: false });
    y += 11;
  }
  const where = [label.siteCode, label.placePath].filter(Boolean).join(" · ");
  if (y + 8 <= bottom) doc.fontSize(7).fillColor("#333333").text(where, textX, y, { width: textWidth, height: bottom - y, ellipsis: "…" });
  doc.fillColor("#000000");
}

/** The sheets: labels fill from `start` on the first sheet and from position 1 on every later one. */
export async function labelsPdf(labels: LabelData[], start: number): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");
  return new Promise((resolve, reject) => {
    try {
      for (const label of labels) qrMatrix(label.tag); // refuse an over-long tag before any page is written
    } catch (error) {
      reject(error);
      return;
    }
    const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: "Asset labels", Author: "AssetFlow" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    labels.forEach((label, index) => {
      const slot = start - 1 + index;
      if (index > 0 && slot % LABELS_PER_SHEET === 0) doc.addPage();
      drawLabel(doc, label, (slot % LABELS_PER_SHEET) + 1);
    });
    doc.end();
  });
}

type Row = { lab:string; tag: string; name: string; asset_number: string | null; site_code: string; place_id: string | null; archived: boolean };

/**
 * The labels for a set of items, a place (with the places inside it) or one item. Archived items are not labelled
 * and are returned in `leftOut` instead.
 */
export async function labelData(
  tx: Tx,
  actor: Actor,
  source: { ids: string[] } | { placeId: string } | { itemId: string },
  allowed: LabScope = "all",
): Promise<{ labels: LabelData[]; leftOut: { tag: string; name: string }[] }> {
  let where;
  if ("ids" in source) {
    const ids = [...new Set(source.ids)];
    if (ids.length > MAX_LABELS) throw validation([{ path: "ids", message: TOO_MANY }]);
    if (ids.length === 0 || ids.some((id) => !isUuid(id))) throw validation([{ path: "ids", message: "Choose the items to label." }]);
    where = sql`i.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
  } else if ("itemId" in source) {
    if (!isUuid(source.itemId)) throw validation([{ path: "item", message: "That item no longer exists." }]);
    where = sql`i.id = ${source.itemId}::uuid`;
  } else {
    if (!isUuid(source.placeId)) throw validation([{ path: "place", message: "That place no longer exists." }]);
    where = sql`i.place_id in (
      with recursive down as (select id from places where id = ${source.placeId}::uuid union all select p.id from places p join down on p.parent_id = down.id)
      select id from down)`;
  }
  const found = rows<Row>(
    await tx.execute(sql`
      select i.lab_id as lab, i.tag, n.name, i.asset_number, l.code as site_code, i.place_id, (i.archived_at is not null) as archived
      from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
      where ${where} order by lower(i.tag)`),
  );
  if (found.some(row=>!inScope(allowed,row.lab))) throw notFound("Items unavailable.");
  if (found.length > MAX_LABELS) throw validation([{ path: "place", message: TOO_MANY }]);
  const paths = new Map((await listPlaces(tx, actor, { archived: true },allowed)).map((place) => [place.id, place.path]));
  const labels: LabelData[] = [];
  const leftOut: { tag: string; name: string }[] = [];
  for (const row of found) {
    if (row.archived) leftOut.push({ tag: row.tag, name: row.name });
    else labels.push({ tag: row.tag, name: row.name, assetNumber: row.asset_number, siteCode: row.site_code, placePath: row.place_id ? (paths.get(row.place_id) ?? null) : null });
  }
  return { labels, leftOut };
}
