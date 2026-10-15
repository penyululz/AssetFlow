/**
 * Excel and PDF versions of a weekly report.
 *
 * Both are produced from the same stored revision that the screen shows, so their figures cannot differ
 * from it or from each other. Nothing here recalculates from live inventory.
 */
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import type { RevisionMeta, WeekReport } from "./reports";
import { addTemplateTabs, type FilledWeekRow } from "./workbook-template";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 09-Oct-2026 from a plain date or an instant, in Malaysia time. */
export function displayDate(value: string | null | undefined, withTime = false): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-");
    return `${day}-${MONTHS[Number(month) - 1]}-${year}`;
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "numeric", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(new Date(value))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.day}-${MONTHS[Number(parts.month) - 1]}-${parts.year}${withTime ? ` ${parts.hour}:${parts.minute}` : ""}`;
}

const PRESENCE: Record<string, string> = { present: "Present", missing: "Missing", loaned: "On loan", under_repair: "Away for repair" };
const CONDITION: Record<string, string> = { working: "Working", needs_repair: "Needs repair", not_working: "Not working", incomplete: "Incomplete", not_tested: "Not tested" };
const RESULT: Record<string, string> = { pass: "Pass", fail: "Fail", na: "Not applicable" };
const STATUS: Record<string, string> = { GOOD: "Good", WATCH: "Watch", CRITICAL: "Critical", UNAVAILABLE: "Status unavailable" };
const DECISION: Record<string, string> = { approved: "Approved", returned: "Returned for changes" };
const ACTIVITY: Record<string, string> = {
  issue_raised: "Issue reported", issue_partly_resolved: "Issue partly resolved", issue_resolved: "Issue resolved", issue_reopened: "Issue reopened",
  work_created: "Work order created", work_progress: "Work order updated", work_completed: "Work completed", work_cancelled: "Work cancelled", work_reopened: "Work reopened",
};

const AVAILABILITY_RULE =
  "Availability counts units found present and working, out of all equipment and tools in the lab. Supplies are not counted. A unit nobody checked this week counts with its last result, carried over and marked as not re-checked; a unit with no result is not assumed to work.";

/** One line per condition group of an item, the same breakdown the screen shows. */
function findings(report: WeekReport) {
  return report.rows.flatMap((row) =>
    row.current
      ? row.current.groups.map((group) => ({
          tag: row.item.tag, name: row.item.name, registered: row.item.quantity, units: group.quantity,
          presence: PRESENCE[group.presence] ?? group.presence, condition: CONDITION[group.condition] ?? group.condition,
          note: [group.note, row.departed ? `This item ${row.departed} after it was checked; not counted in the figures.` : null].filter(Boolean).join(" "),
          checked: displayDate(row.current!.checkedAt), by: `${row.current!.checkedBy}${row.current!.autoCarried ? " (carried over, not re-checked)" : row.current!.carried ? " (confirmed unchanged)" : ""}`,
        }))
      : [{ tag: row.item.tag, name: row.item.name, registered: row.item.quantity, units: 0, presence: "", condition: "Not checked this week", note: "", checked: "", by: "" }],
  );
}

/** As the import workbook words them. */
const AVAILABILITY: Record<string, string> = { present: "Available", missing: "Missing", loaned: "Loaned", under_repair: "Under repair" };

/** The report as rows of the import workbook: one register row per record, one weekly row per finding. */
function templateRows(report: WeekReport) {
  const lab = report.lab.code;
  const assets = report.rows.map((row) => ({ lab, item: row.item.name, tag: row.item.tag, kind: row.item.kind, type: null, model: row.item.model, serial: null, quantity: row.item.quantity, location: row.item.location, since: null }));
  const rows = report.rows.flatMap((row): FilledWeekRow[] => {
    // What is open against the record is written once, on the finding it most plainly belongs to: the first that is not simply working.
    const issue = report.issues.find((one) => one.tag === row.item.tag);
    const work = report.workOrders.find((one) => one.tag === row.item.tag);
    const base = { lab, item: row.item.name, tag: row.item.tag, issueType: "", action: "", priority: "", owner: "", due: null as string | null, status: "" };
    if (!row.current) return [{ ...base, quantity: row.item.quantity, availability: "", condition: "", dateChecked: null, remarks: "Not checked this week." }];
    const carrier = Math.max(0, row.current.groups.findIndex((group) => group.presence !== "present" || group.condition !== "working"));
    return row.current.groups.map((group, index) => ({
      ...base,
      quantity: group.quantity,
      availability: AVAILABILITY[group.presence] ?? "",
      condition: group.presence === "missing" ? "Missing" : (CONDITION[group.condition] ?? ""),
      dateChecked: row.current!.checkedAt,
      ...(index === carrier ? { issueType: issue?.types[0] ?? "", action: work?.title ?? "", priority: work?.priority ?? "", owner: work?.owner ?? "", due: work?.dueDate ?? null, status: work?.status ?? (issue ? "Open" : "") } : {}),
      remarks: [group.note, row.current!.autoCarried ? "Carried over from the last check, not re-checked this week." : null, row.departed ? `This item ${row.departed} after it was checked; not counted in the figures.` : null].filter(Boolean).join(" "),
    }));
  });
  return { assets, rows };
}

const reviewLine = (meta: RevisionMeta) =>
  meta.decision ? `${DECISION[meta.decision]} by ${meta.reviewer ?? ""}, ${displayDate(meta.reviewedAt, true)}${meta.comment ? `. ${meta.comment}` : ""}` : "Waiting for review";

/**
 * Text typed by people is written as text. A cell that begins with = + - or @ would otherwise be run as a
 * formula when the file is opened, so it is prefixed with an apostrophe, which spreadsheet programs show as plain text.
 */
export const safeCell = (value: string | number | null | undefined): string | number =>
  typeof value === "number" ? value : /^[=+\-@\t\r]/.test(value ?? "") ? `'${value}` : (value ?? "");

export type SheetColumn = { header: string; key: string; width: number; numeric?: boolean };
export type SheetRow = Record<string, string | number | boolean | null | undefined | string[]>;

/** A data sheet: frozen bold header row, filter, wrapped text, landscape A4 with the header repeated on each printed page. */
/** An assessment's groups in words. A condition that was not recorded is said to be not recorded, never left to look fine. */
export const assessmentCondition = (line: { groups: { quantity: number; functional: string | null; physical: string | null }[] }) =>
  line.groups.map((group) => `${group.quantity}: ${group.functional ?? "function not recorded"}, ${group.physical ?? "physical condition not recorded"}`).join("; ");

export function addSheet(book: ExcelJS.Workbook, name: string, columns: SheetColumn[], data: SheetRow[]) {
  const ws = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }], pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.columns = columns.map((column) => ({ header: column.header, key: column.key, width: column.width }));
  for (const entry of data) {
    ws.addRow(Object.fromEntries(columns.map((column) => {
      const value = entry[column.key];
      return [column.key, safeCell(typeof value === "number" || typeof value === "string" ? value : value == null ? "" : String(value))];
    })));
  }
  ws.getRow(1).font = { bold: true };
  ws.eachRow((row) => (row.alignment = { vertical: "top", wrapText: true }));
  columns.forEach((column, index) => column.numeric && (ws.getColumn(index + 1).alignment = { horizontal: "right", vertical: "top" }));
  if (data.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  ws.pageSetup.printTitlesRow = "1:1";
  return ws;
}

export async function reportToExcel(meta: RevisionMeta, report: WeekReport): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = "AssetFlow";
  book.created = new Date(meta.submittedAt);

  const sheet = (name: string, columns: SheetColumn[], data: SheetRow[]) => addSheet(book, name, columns, data);
  const a = report.availability;
  const summary = book.addWorksheet("Summary", { pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  summary.columns = [{ width: 30 }, { width: 80 }];
  const facts: [string, string | number][] = [
    ["Report", meta.ref],
    ["Lab", meta.lab],
    ["Week ending", displayDate(meta.weekEnding)],
    ["Revision", meta.revision],
    ["Submitted", `${meta.submittedBy}, ${displayDate(meta.submittedAt, true)}`],
    ["Review", reviewLine(meta)],
    ["Status", STATUS[report.summary.status] ?? report.summary.status],
    ["Headline", report.summary.headline],
    ...report.summary.attention.map((line, index): [string, string] => [index === 0 ? "Needs attention" : "", line]),
    ["Availability (%)", a.percent === null ? "Not available" : a.percent],
    ["Working and present (units)", a.workingUnits],
    ["Registered units", a.eligibleUnits],
    ["Checked this week (units)", a.checkedUnits],
    ["Carried over, not re-checked (units)", a.carriedUnits ?? 0],
    ["Not checked (units)", a.unknownUnits],
    ["Open issues", report.issues.length],
    ["Open work orders", report.workOrders.length],
    ["How availability is counted", AVAILABILITY_RULE],
  ];
  for (const [label, value] of facts) summary.addRow([label, safeCell(value)]);
  summary.getColumn(1).font = { bold: true };
  summary.eachRow((row) => (row.alignment = { vertical: "top", wrapText: true }));

  // The register and the week in the layout of the workbook people fill in and import: the same columns, the
  // same words. Someone who knows the template can read the export, and it can be imported elsewhere as it is.
  addTemplateTabs(book, { week: meta.weekEnding, preparedBy: meta.submittedBy, ...templateRows(report) });

  sheet(
    "Equipment",
    [
      { header: "Tag", key: "tag", width: 16 }, { header: "Item", key: "name", width: 32 }, { header: "Registered units", key: "registered", width: 12, numeric: true },
      { header: "Units in this finding", key: "units", width: 12, numeric: true }, { header: "Presence", key: "presence", width: 18 }, { header: "Condition", key: "condition", width: 22 },
      { header: "Fault or note", key: "note", width: 40 }, { header: "Checked", key: "checked", width: 14 }, { header: "Checked by", key: "by", width: 28 },
    ],
    findings(report),
  );
  sheet(
    "Issues",
    [
      { header: "Issue", key: "ref", width: 12 }, { header: "Tag", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Problem", key: "summary", width: 44 },
      { header: "Types", key: "types", width: 28 }, { header: "First noticed", key: "first", width: 14 }, { header: "Age at report (days)", key: "ageDays", width: 12, numeric: true },
      { header: "Affected", key: "affected", width: 10, numeric: true }, { header: "Outstanding", key: "outstanding", width: 12, numeric: true },
    ],
    report.issues.map((issue) => ({ ...issue, types: issue.types.join(", "), first: displayDate(issue.firstIdentified) })),
  );
  sheet(
    "Work orders",
    [
      { header: "Work order", key: "ref", width: 12 }, { header: "Title", key: "title", width: 40 }, { header: "Tag", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 },
      { header: "Priority", key: "priority", width: 12 }, { header: "Status", key: "status", width: 22 }, { header: "Waiting on", key: "holdReason", width: 34 },
      { header: "Owner", key: "owner", width: 22 }, { header: "Due", key: "due", width: 14 }, { header: "Overdue at report", key: "overdue", width: 12 },
    ],
    report.workOrders.map((order) => ({ ...order, owner: order.owner ?? "Not assigned", due: order.dueDate ? displayDate(order.dueDate) : "No date set", overdue: order.overdue ? "Yes" : "No" })),
  );
  sheet(
    "Activity",
    [
      { header: "Date", key: "on", width: 14 }, { header: "What happened", key: "what", width: 24 }, { header: "Reference", key: "ref", width: 12 }, { header: "Tag", key: "tag", width: 16 },
      { header: "Item", key: "itemName", width: 30 }, { header: "Details", key: "text", width: 60 }, { header: "By", key: "by", width: 24 },
    ],
    (report.activity ?? []).map((line) => ({ ...line, on: displayDate(line.on), what: ACTIVITY[line.kind] ?? line.kind })),
  );
  sheet(
    "Assessments",
    [
      { header: "Tag", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Assessment", key: "ref", width: 16 }, { header: "Assessed", key: "assessed", width: 18 },
      { header: "By", key: "assessor", width: 22 }, { header: "Condition", key: "condition", width: 50 }, { header: "Issue types", key: "types", width: 34 }, { header: "Actions needed", key: "actions", width: 34 },
      { header: "Recommendation", key: "recommendation", width: 22 }, { header: "Notes", key: "notes", width: 44 }, { header: "Attachments", key: "attachments", width: 12, numeric: true }, { header: "Caution", key: "caution", width: 44 },
    ],
    (report.assessments ?? []).map((line) => ({
      tag: line.tag, itemName: line.itemName, assessor: line.assessor, recommendation: line.recommendation, notes: line.notes, attachments: line.attachments, assessed: displayDate(line.assessedAt, true), ref: `${line.ref}${line.revision > 1 ? ` rev ${line.revision}` : ""}`, condition: assessmentCondition(line),
      types: line.issueTypes.join("; "), actions: line.actions.join("; "),
      caution: line.poolChanged ? `Assessed when the record held ${line.assessedQuantity} units; it held a different number at the end of this week.` : "",
    })),
  );
  sheet(
    "Checklist",
    [
      { header: "Check", key: "text", width: 60 }, { header: "Must be answered", key: "required", width: 14 }, { header: "Result", key: "result", width: 18 },
      { header: "Note", key: "note", width: 50 }, { header: "Checked by", key: "checkedBy", width: 24 },
    ],
    (report.checklist?.items ?? []).map((item) => ({ text: item.text, required: item.required ? "Yes" : "No", result: item.result ? RESULT[item.result]! : "Not answered", note: item.note ?? "", checkedBy: item.checkedBy ?? "" })),
  );
  return Buffer.from(await book.xlsx.writeBuffer());
}

export type Column = { header: string; width: number; right?: boolean };
export type PdfTools = {
  doc: InstanceType<typeof PDFDocument>;
  left: number;
  width: number;
  heading: (text: string) => void;
  line: (label: string, value: string) => void;
  table: (columns: Column[], data: string[][], empty: string) => void;
};

/** An A4 document with shared heading, line and table helpers, and a footer with the page number on every page. */
export function pdfDocument(title: string, footer: string, body: (tools: PdfTools) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: title, Author: "AssetFlow" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 20;
    const heading = (text: string) => {
      if (doc.y > bottom() - 60) doc.addPage();
      doc.moveDown(0.8).font("Helvetica-Bold").fontSize(13).text(text, left, doc.y, { width }).moveDown(0.3).font("Helvetica").fontSize(9);
    };
    const line = (label: string, value: string) => {
      doc.font("Helvetica-Bold").text(`${label}: `, left, doc.y, { continued: true, width }).font("Helvetica").text(value);
    };

    /** A table whose header is repeated on every page it runs onto; a row is never split across pages. */
    const table = (columns: Column[], data: string[][], empty: string) => {
      if (data.length === 0) {
        doc.font("Helvetica-Oblique").text(empty, left, doc.y, { width }).font("Helvetica");
        return;
      }
      const total = columns.reduce((sum, column) => sum + column.width, 0);
      const widths = columns.map((column) => (column.width / total) * width);
      const draw = (cells: string[], bold: boolean) => {
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
        const height = Math.max(...cells.map((cell, index) => doc.heightOfString(cell || " ", { width: widths[index]! - 6 }))) + 6;
        if (doc.y + height > bottom()) {
          doc.addPage();
          if (!bold) draw(columns.map((column) => column.header), true);
        }
        const top = doc.y;
        let x = left;
        cells.forEach((cell, index) => {
          doc.text(cell || "", x + 3, top + 3, { width: widths[index]! - 6, align: columns[index]!.right ? "right" : "left" });
          x += widths[index]!;
        });
        doc.moveTo(left, top + height).lineTo(left + width, top + height).lineWidth(bold ? 1 : 0.3).strokeColor("#888888").stroke();
        doc.y = top + height;
      };
      draw(columns.map((column) => column.header), true);
      for (const entry of data) draw(entry, false);
      doc.font("Helvetica").fontSize(9);
    };

    body({ doc, left, width, heading, line, table });

    // Footer on every page: what this is, and the page number.
    const pages = doc.bufferedPageRange();
    for (let index = 0; index < pages.count; index++) {
      doc.switchToPage(pages.start + index);
      // The footer sits inside the bottom margin; without this, writing there would start a new page.
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(8).fillColor("#555555");
      doc.text(footer, left, doc.page.height - 30, { width: width - 80, lineBreak: false });
      doc.text(`Page ${index + 1} of ${pages.count}`, left, doc.page.height - 30, { width, align: "right", lineBreak: false });
    }
    doc.end();
  });
}

export function reportToPdf(meta: RevisionMeta, report: WeekReport): Promise<Buffer> {
  return pdfDocument(`${meta.ref} weekly report`, `${meta.ref}, revision ${meta.revision}. As submitted ${displayDate(meta.submittedAt, true)}.`, ({ doc, left, width, heading, line, table }) => {
    doc.font("Helvetica-Bold").fontSize(18).text("Weekly report", left, doc.y, { width });
    doc.font("Helvetica").fontSize(11).text(`${meta.ref}   ${meta.lab}   Week ending ${displayDate(meta.weekEnding)}   Revision ${meta.revision}`, { width });
    doc.fontSize(9).moveDown(0.4);
    line("Submitted", `${meta.submittedBy}, ${displayDate(meta.submittedAt, true)}`);
    line("Review", reviewLine(meta));

    heading("Summary");
    const a = report.availability;
    line("Status", STATUS[report.summary.status] ?? report.summary.status);
    doc.text(report.summary.headline, left, doc.y, { width });
    for (const entry of report.summary.attention) doc.text(`•  ${entry}`, left + 8, doc.y, { width: width - 8 });
    doc.moveDown(0.3);
    line("Availability", a.percent === null ? "Not available" : `${a.percent}% (${a.workingUnits} of ${a.eligibleUnits} units present and working)`);
    line("Checked this week", `${a.checkedUnits} of ${a.eligibleUnits} units; ${a.carriedUnits ? `${a.carriedUnits} carried over, not re-checked; ` : ""}${a.unknownUnits} not checked`);
    doc.fillColor("#555555").text(AVAILABILITY_RULE, left, doc.y, { width }).fillColor("#000000");

    heading("Equipment and tools");
    table(
      [{ header: "Tag", width: 14 }, { header: "Item", width: 24 }, { header: "Units", width: 7, right: true }, { header: "Presence", width: 12 }, { header: "Condition", width: 14 }, { header: "Fault or note", width: 24 }, { header: "Checked", width: 18 }],
      findings(report).map((f) => [f.tag, f.name, f.units ? `${f.units} of ${f.registered}` : String(f.registered), f.presence, f.condition, f.note, f.checked ? `${f.checked}, ${f.by}` : ""]),
      "Nothing to inspect in this lab.",
    );

    if (report.assessments) {
      heading(`Latest detailed assessments (${report.assessments.length} of ${report.rows.length} items)`);
      table(
        [{ header: "Item", width: 24 }, { header: "Assessed", width: 18 }, { header: "Condition", width: 30 }, { header: "Actions and recommendation", width: 28 }],
        report.assessments.map((line) => [
          `${line.tag} ${line.itemName}`,
          `${displayDate(line.assessedAt)}, ${line.assessor}`,
          `${assessmentCondition(line)}${line.poolChanged ? ` (assessed as ${line.assessedQuantity} units)` : ""}`,
          [...line.actions, line.recommendation].filter(Boolean).join("; "),
        ]),
        "No listed item had a detailed assessment by the end of this week.",
      );
    }

    heading(`During the week (${(report.activity ?? []).length})`);
    table(
      [{ header: "Date", width: 12 }, { header: "What happened", width: 20 }, { header: "Item", width: 24 }, { header: "Details", width: 34 }, { header: "By", width: 14 }],
      (report.activity ?? []).map((entry) => [displayDate(entry.on), `${ACTIVITY[entry.kind] ?? entry.kind} ${entry.ref}`, `${entry.tag} ${entry.itemName}`, entry.text, entry.by]),
      "Nothing was recorded during the week.",
    );

    heading(`Open issues at the end of the week (${report.issues.length})`);
    table(
      [{ header: "Issue", width: 10 }, { header: "Item", width: 26 }, { header: "Problem", width: 34 }, { header: "First noticed", width: 16 }, { header: "Outstanding", width: 12, right: true }],
      report.issues.map((issue) => [issue.ref, `${issue.tag} ${issue.itemName}`, `${issue.summary} (${issue.types.join(", ")})`, `${displayDate(issue.firstIdentified)}, ${issue.ageDays} days`, `${issue.outstanding} of ${issue.affected}`]),
      report.noIncidentsDeclared ? "Confirmed: no maintenance or incidents to report this week." : "No open issues.",
    );

    heading(`Open work orders (${report.workOrders.length})`);
    table(
      [{ header: "Work order", width: 26 }, { header: "Item", width: 22 }, { header: "Priority", width: 9 }, { header: "Status", width: 20 }, { header: "Owner", width: 13 }, { header: "Due", width: 12 }],
      report.workOrders.map((order) => [`${order.ref} ${order.title}`, `${order.tag} ${order.itemName}`, order.priority, `${order.status}${order.holdReason ? `: ${order.holdReason}` : ""}`, order.owner ?? "Not assigned", `${order.dueDate ? displayDate(order.dueDate) : "No date set"}${order.overdue ? " (overdue)" : ""}`]),
      "No open work orders.",
    );

    heading(report.checklist ? `Checklist: ${report.checklist.name}, version ${report.checklist.version}` : "Checklist");
    table(
      [{ header: "Check", width: 46 }, { header: "Result", width: 14 }, { header: "Note", width: 40 }],
      (report.checklist?.items ?? []).map((item) => [item.text, item.result ? RESULT[item.result]! : "Not answered", item.note ?? ""]),
      "No checklist is set up for this lab.",
    );

  });
}