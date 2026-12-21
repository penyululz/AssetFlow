/**
 * Excel and PDF versions of a weekly report.
 *
 * Both are produced from the same stored revision that the screen shows, so their figures cannot differ
 * from it or from each other. Nothing here recalculates from live inventory.
 */
import { timeZone } from "@/lib/domain/zone";
import type ExcelJS from "exceljs";
import type PDFDocument from "pdfkit";
import type { RevisionMeta, WeekReport } from "./reports";
import { addTemplateTabs, head, INK, type FilledWeekRow } from "../workbooks/workbook-template";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 09-Oct-2026 from a plain date or an instant, in Malaysia time. */
export function displayDate(value: string | null | undefined, withTime = false): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-");
    return `${day}-${MONTHS[Number(month) - 1]}-${year}`;
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timeZone(), year: "numeric", month: "numeric", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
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

const KIND: Record<string, string> = { equipment: "Equipment", tool: "Tool", supply: "Supply" };
const LIFECYCLE: Record<string, string> = { active: "In use", retired: "Retired", disposed: "Disposed", lost: "Lost" };
const ISSUE_STEP: Record<string, string> = { raised: "Reported", partly_resolved: "Partly resolved", resolved: "Resolved", reopened: "Reopened" };
const DETAILS_RECORDED =
  "Recorded when the week was submitted and kept with this report: item details and custom fields, and every issue and work order open at some point in the week, with their history up to the week-ending date. Owners, priorities and due dates are as they were at submission.";
const NOT_RECORDED =
  "This report was submitted before AssetFlow kept item details, custom fields, and issue and work order history with weekly reports, so they are not in this file. Reports submitted from now on include them.";

/** A custom field's answer in words. */
const answerText = (answer: { kind: string; value: string } | undefined) =>
  !answer ? "" : answer.kind === "yes_no" ? (answer.value === "yes" ? "Yes" : answer.value === "no" ? "No" : answer.value) : answer.kind === "date" ? displayDate(answer.value) : answer.value;

const AVAILABILITY_RULE =
  "Availability counts units found present and working, out of all equipment and tools at the site. Supplies are not counted. A unit nobody checked this week counts with its last result, carried over and marked as not re-checked; a unit with no result is not assumed to work.";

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
  const recorded = new Map((report.details?.items ?? []).map((item) => [item.itemId, item]));
  const assets = report.rows.map((row) => {
    const detail = recorded.get(row.item.id);
    return {
      lab, item: row.item.name, tag: row.item.tag, kind: row.item.kind, type: detail?.productType ?? null, model: row.item.model, assetNumber: detail?.assetNumber ?? null, person: detail?.person ?? null, serial: detail?.serial ?? null, quantity: row.item.quantity,
      location: row.item.location, since: detail?.inLabSince ?? null, cpu: detail?.cpu, ram: detail?.ram, storage: detail?.storage, os: detail?.os, ipAddress: detail?.ipAddress, teachingUse: detail?.teachingUse, notes: detail?.notes,
    };
  });
  const rows = report.rows.flatMap((row): FilledWeekRow[] => {
    // What is open against the record is written once, on the finding it most plainly belongs to: the first that is not simply working.
    const issues = report.issues.filter((one) => one.tag === row.item.tag);
    const orders = report.workOrders.filter((one) => one.tag === row.item.tag);
    const [issue] = issues;
    const [work] = orders;
    // The columns hold one issue and one work order, as the import reads them; any others open on the record are named in the remarks.
    const others = (from: number) => {
      const named = [...issues.slice(from).map((one) => `${one.ref} ${one.summary}`), ...orders.slice(from).map((one) => `${one.ref} ${one.title} (${one.status})`)];
      return named.length ? `${from ? "Also open" : "Open"}: ${named.join("; ")}.` : null;
    };
    const base = { lab, item: row.item.name, tag: row.item.tag, issueType: "", action: "", priority: "", owner: "", due: null as string | null, status: "" };
    if (!row.current) return [{ ...base, quantity: row.item.quantity, availability: "", condition: "", dateChecked: null, remarks: ["Not checked this week.", others(0)].filter(Boolean).join(" ") }];
    const carrier = Math.max(0, row.current.groups.findIndex((group) => group.presence !== "present" || group.condition !== "working"));
    return row.current.groups.map((group, index) => ({
      ...base,
      quantity: group.quantity,
      availability: AVAILABILITY[group.presence] ?? "",
      condition: group.presence === "missing" ? "Missing" : (CONDITION[group.condition] ?? ""),
      dateChecked: row.current!.checkedAt,
      ...(index === carrier ? { issueType: issue?.types[0] ?? "", action: work?.title ?? "", priority: work?.priority ?? "", owner: work?.owner ?? "", due: work?.dueDate ?? null, status: work?.status ?? (issue ? "Open" : "") } : {}),
      remarks: [
        group.note, row.current!.autoCarried ? "Carried over from the last check, not re-checked this week." : null, row.departed ? `This item ${row.departed} after it was checked; not counted in the figures.` : null,
        index === carrier ? others(1) : null,
      ].filter(Boolean).join(" "),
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
  ws.eachRow((row) => (row.alignment = { vertical: "top", wrapText: true }));
  columns.forEach((column, index) => column.numeric && (ws.getColumn(index + 1).alignment = { horizontal: "right", vertical: "top" }));
  head(ws, 1);
  if (data.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  ws.pageSetup.printTitlesRow = "1:1";
  return ws;
}

/**
 * The first sheet of an export: a title, then a label and its value on each line. A line with no value starts a
 * section. No line is left blank, so the sheet can also be read by a program.
 */
export function addSummary(book: ExcelJS.Workbook, title: string, facts: [string, (string | number)?][]) {
  const ws = book.addWorksheet("Summary", { pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.columns = [{ width: 44 }, { width: 80 }];
  ws.addRow([title]);
  for (const [label, value] of facts) ws.addRow(value === undefined ? [label] : [label, safeCell(value)]);
  ws.eachRow((row, number) => {
    row.alignment = { vertical: "top", horizontal: "left", wrapText: true };
    row.getCell(1).font = { name: "Calibri", size: 11, bold: true };
    const section = number > 1 && facts[number - 2]![1] === undefined;
    if (number > 1 && !section) return void row.eachCell((cell) => (cell.border = { bottom: { style: "hair", color: { argb: "FFD2D9D4" } } }));
    for (const column of [1, 2]) row.getCell(column).fill = { type: "pattern", pattern: "solid", fgColor: { argb: section ? "FFE8F7ED" : INK } };
    row.getCell(1).font = { name: "Calibri", bold: true, size: section ? 12 : 16, color: { argb: section ? INK : "FFFFFFFF" } };
    row.height = section ? 22 : 30;
    row.alignment = { vertical: "middle" };
  });
  return ws;
}

export async function reportToExcel(meta: RevisionMeta, report: WeekReport): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  book.creator = "AssetFlow";
  book.created = new Date(meta.submittedAt);

  const sheet = (name: string, columns: SheetColumn[], data: SheetRow[]) => addSheet(book, name, columns, data);
  const a = report.availability;
  addSummary(book, "Weekly report", [
    ["Report", meta.ref],
    ["Site", meta.lab],
    ["Week ending", displayDate(meta.weekEnding)],
    ["Revision", meta.revision],
    ["Submitted", `${meta.submittedBy}, ${displayDate(meta.submittedAt, true)}`],
    ["Review", reviewLine(meta)],
    ["Result"],
    ["Status", STATUS[report.summary.status] ?? report.summary.status],
    ["Headline", report.summary.headline],
    ...(report.inspectionNotes ? [["Inspection notes", report.inspectionNotes] as [string, string]] : []),
    ...report.summary.attention.map((line, index): [string, string] => [index === 0 ? "Needs attention" : "", line]),
    ["Figures"],
    ["Availability (%)", a.percent === null ? "Not available" : a.percent],
    ["Working and present (units)", a.workingUnits],
    ["Registered units", a.eligibleUnits],
    ["Checked this week (units)", a.checkedUnits],
    ["Carried over, not re-checked (units)", a.carriedUnits ?? 0],
    ["Not checked (units)", a.unknownUnits],
    ["Open issues", report.issues.length],
    ["Open work orders", report.workOrders.length],
    ["About this report"],
    ["How availability is counted", AVAILABILITY_RULE],
    ["Item details, issue and work order history", report.details ? DETAILS_RECORDED : NOT_RECORDED],
  ]);

  // The register and the week in the layout of the workbook people fill in and import: the same columns, the
  // same words. Someone who knows the template can read the export, and it can be imported elsewhere as it is.
  addTemplateTabs(book, { week: meta.weekEnding, preparedBy: meta.submittedBy, ...templateRows(report) });

  sheet(
    "Inspection results",
    [
      { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "name", width: 32 }, { header: "Registered units", key: "registered", width: 12, numeric: true },
      { header: "Units in this finding", key: "units", width: 12, numeric: true }, { header: "Presence", key: "presence", width: 18 }, { header: "Condition", key: "condition", width: 22 },
      { header: "Fault or note", key: "note", width: 40 }, { header: "Checked", key: "checked", width: 14 }, { header: "Checked by", key: "by", width: 28 },
    ],
    findings(report),
  );
  const details = report.details;
  const notRecorded = (name: string) => addSheet(book, name, [{ header: "Not recorded in this report", key: "note", width: 110 }], [{ note: NOT_RECORDED }]);
  if (details) {
    // One column for every custom field answered on any item, in the order they first appear.
    const customLabels = [...new Set(details.items.flatMap((item) => item.custom.map((answer) => answer.label)))];
    const byId = new Map(report.rows.map((row) => [row.item.id, row.item]));
    // Details only some kinds of asset have. Each gets a column only when an asset in this report has one.
    const special: SheetColumn[] = [
        { header: "Used for", key: "teachingUse", width: 22 }, { header: "Main role", key: "coreRole", width: 18 },
        { header: "CPU", key: "cpu", width: 18 }, { header: "RAM", key: "ram", width: 12 }, { header: "Storage", key: "storage", width: 14 }, { header: "Operating system", key: "os", width: 18 },
        { header: "Graphics", key: "gpu", width: 16 }, { header: "Screen", key: "screen", width: 14 }, { header: "Network", key: "network", width: 14 }, { header: "Other specifications", key: "otherSpecs", width: 24 },
        { header: "IP address", key: "ipAddress", width: 16 }, { header: "AnyDesk ID", key: "anydeskId", width: 14 },
    ].filter((column) => details.items.some((item) => (item as unknown as Record<string, unknown>)[column.key]));
    sheet(
      "Asset details",
      [
        { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "name", width: 32 }, { header: "Kind", key: "kind", width: 12 }, { header: "Product type", key: "productType", width: 22 },
        { header: "Brand", key: "brand", width: 18 }, { header: "Model", key: "model", width: 24 }, { header: "Serial number", key: "serial", width: 20 },
        { header: "Asset number", key: "assetNumber", width: 18 }, { header: "Person in charge", key: "person", width: 24 }, { header: "Units", key: "units", width: 8, numeric: true },
        { header: "Location", key: "location", width: 18 }, { header: "Place", key: "place", width: 26 }, { header: "At this site since", key: "since", width: 14 }, { header: "Purchase date", key: "purchased", width: 14 },
        { header: "Status", key: "lifecycle", width: 12 }, { header: "Notes", key: "notes", width: 40 }, ...special,
        ...customLabels.map((label, index) => ({ header: label, key: `custom${index}`, width: 18 })),
      ],
      details.items.map(({ custom, ...item }) => {
        const listed = byId.get(item.itemId);
        return {
          ...item, name: listed?.name ?? "", kind: KIND[listed?.kind ?? ""] ?? listed?.kind ?? "", units: listed?.quantity ?? "", since: displayDate(item.inLabSince), purchased: displayDate(item.purchaseDate),
          lifecycle: LIFECYCLE[item.lifecycle] ?? item.lifecycle,
          ...Object.fromEntries(customLabels.map((label, index) => [`custom${index}`, answerText(custom.find((answer) => answer.label === label))])),
        };
      }),
    );
    sheet(
      "Issues",
      [
        { header: "Issue", key: "ref", width: 12 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Problem", key: "summary", width: 44 },
        { header: "Types", key: "types", width: 28 }, { header: "First noticed", key: "first", width: 14 }, { header: "Age at report (days)", key: "ageDays", width: 12, numeric: true },
        { header: "Affected", key: "affected", width: 10, numeric: true }, { header: "Outstanding", key: "outstanding", width: 12, numeric: true },
        { header: "At the end of the week", key: "state", width: 16 }, { header: "Reported by", key: "reportedBy", width: 22 }, { header: "Recorded", key: "recorded", width: 18 },
        { header: "Work orders", key: "workOrders", width: 18 }, { header: "Latest note", key: "latest", width: 44 },
      ],
      details.issues.map(({ history: _history, ...issue }) => ({
        ...issue, types: issue.types.join(", "), first: displayDate(issue.firstIdentified), recorded: displayDate(issue.recordedAt, true), workOrders: issue.workOrders.join(", "),
        state: issue.outstanding === 0 ? "Resolved" : issue.outstanding < issue.affected ? "Partly resolved" : "Open",
        latest: [..._history].reverse().find((step) => step.note && step.kind !== "raised")?.note ?? "",
      })),
    );
    sheet(
      "Issue history",
      [
        { header: "Issue", key: "ref", width: 12 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Problem", key: "summary", width: 36 },
        { header: "Date and time", key: "at", width: 18 }, { header: "What happened", key: "what", width: 18 }, { header: "Units", key: "quantity", width: 8, numeric: true },
        { header: "Note", key: "note", width: 44 }, { header: "By", key: "by", width: 22 }, { header: "During this week", key: "inWeek", width: 12 },
      ],
      details.issues.flatMap((issue) => issue.history.map((step) => ({
        ref: issue.ref, tag: issue.tag, itemName: issue.itemName, summary: issue.summary, at: displayDate(step.at, true), what: ISSUE_STEP[step.kind] ?? step.kind,
        quantity: step.quantity ?? "", note: step.kind === "raised" ? "" : (step.note ?? ""), by: step.by, inWeek: step.inWeek ? "Yes" : "No",
      }))),
    );
    sheet(
      "Work orders",
      [
        { header: "Work order", key: "ref", width: 12 }, { header: "Title", key: "title", width: 40 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 },
        { header: "Priority", key: "priority", width: 12 }, { header: "Status", key: "status", width: 22 }, { header: "Waiting on", key: "holdReason", width: 34 },
        { header: "Owner", key: "owner", width: 22 }, { header: "Due", key: "due", width: 14 }, { header: "Overdue at report", key: "overdue", width: 12 },
        { header: "Still open at the end of the week", key: "open", width: 14 }, { header: "Description", key: "description", width: 44 }, { header: "Issue", key: "issue", width: 12 },
        { header: "Actions needed", key: "actions", width: 30 }, { header: "Created", key: "created", width: 18 }, { header: "Created by", key: "createdBy", width: 22 },
        { header: "Needs a test", key: "requiresTest", width: 10 }, { header: "Test result", key: "testResult", width: 14 }, { header: "Outcome", key: "outcome", width: 20 },
        { header: "Completion note", key: "completionNote", width: 40 }, { header: "Completed", key: "completed", width: 18 }, { header: "Completed by", key: "completedBy", width: 22 },
      ],
      details.workOrders.map(({ history: _history, ...order }) => ({
        ...order, owner: order.owner ?? "Not assigned", due: order.dueDate ? displayDate(order.dueDate) : "No date set", overdue: order.overdue ? "Yes" : "No", open: order.openAtEnd ? "Yes" : "No",
        actions: order.actions.join("; "), created: displayDate(order.createdAt, true), requiresTest: order.requiresTest ? "Yes" : "No", testResult: order.testResult ?? "",
        completed: displayDate(order.completedAt, true),
      })),
    );
    sheet(
      "Work order progress",
      [
        { header: "Work order", key: "ref", width: 12 }, { header: "Title", key: "title", width: 36 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 28 },
        { header: "Date and time", key: "at", width: 18 }, { header: "From", key: "from", width: 20 }, { header: "To", key: "to", width: 20 },
        { header: "Note", key: "note", width: 44 }, { header: "By", key: "by", width: 22 }, { header: "During this week", key: "inWeek", width: 12 },
      ],
      details.workOrders.flatMap((order) => order.history.map((step) => ({
        ref: order.ref, title: order.title, tag: order.tag, itemName: order.itemName, at: displayDate(step.at, true), from: step.from ?? "Created", to: step.to, note: step.note ?? "", by: step.by, inWeek: step.inWeek ? "Yes" : "No",
      }))),
    );
  } else {
    notRecorded("Asset details");
    sheet(
      "Issues",
      [
        { header: "Issue", key: "ref", width: 12 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Problem", key: "summary", width: 44 },
        { header: "Types", key: "types", width: 28 }, { header: "First noticed", key: "first", width: 14 }, { header: "Age at report (days)", key: "ageDays", width: 12, numeric: true },
        { header: "Affected", key: "affected", width: 10, numeric: true }, { header: "Outstanding", key: "outstanding", width: 12, numeric: true },
      ],
      report.issues.map((issue) => ({ ...issue, types: issue.types.join(", "), first: displayDate(issue.firstIdentified) })),
    );
    notRecorded("Issue history");
    sheet(
      "Work orders",
      [
        { header: "Work order", key: "ref", width: 12 }, { header: "Title", key: "title", width: 40 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 },
        { header: "Priority", key: "priority", width: 12 }, { header: "Status", key: "status", width: 22 }, { header: "Waiting on", key: "holdReason", width: 34 },
        { header: "Owner", key: "owner", width: 22 }, { header: "Due", key: "due", width: 14 }, { header: "Overdue at report", key: "overdue", width: 12 },
      ],
      report.workOrders.map((order) => ({ ...order, owner: order.owner ?? "Not assigned", due: order.dueDate ? displayDate(order.dueDate) : "No date set", overdue: order.overdue ? "Yes" : "No" })),
    );
    notRecorded("Work order progress");
  }
  sheet(
    "Activity",
    [
      { header: "Date", key: "on", width: 14 }, { header: "What happened", key: "what", width: 24 }, { header: "Reference", key: "ref", width: 12 }, { header: "Asset ID", key: "tag", width: 16 },
      { header: "Item", key: "itemName", width: 30 }, { header: "Details", key: "text", width: 60 }, { header: "By", key: "by", width: 24 },
    ],
    (report.activity ?? []).map((line) => ({ ...line, on: displayDate(line.on), what: ACTIVITY[line.kind] ?? line.kind })),
  );
  sheet(
    "Assessments",
    [
      { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Assessment", key: "ref", width: 16 }, { header: "Assessed", key: "assessed", width: 18 },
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

/** The application's own green. */
const GREEN = "#066a22";

export type Column = { header: string; width: number; right?: boolean };
export type PdfTools = {
  doc: InstanceType<typeof PDFDocument>;
  left: number;
  width: number;
  /** The band across the top of the first page: what this is, and what it covers. */
  banner: (title: string, covers: string) => void;
  /** The figures that matter most, side by side. */
  figures: (entries: { label: string; value: string; note?: string }[]) => void;
  heading: (text: string) => void;
  line: (label: string, value: string) => void;
  table: (columns: Column[], data: string[][], empty: string) => void;
};

/** An A4 document with shared heading, line and table helpers, and a footer with the page number on every page. */
export async function pdfDocument(title: string, footer: string, body: (tools: PdfTools) => void): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true, info: { Title: title, Author: "AssetFlow" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom - 20;
    const banner = (text: string, covers: string) => {
      doc.font("Helvetica").fontSize(10);
      const height = 62 + doc.heightOfString(covers, { width });
      doc.rect(0, 0, doc.page.width, height).fill(GREEN);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(20).text(text, left, 24, { width });
      doc.font("Helvetica").fontSize(10).text(covers, left, 50, { width });
      doc.fillColor("#000000").fontSize(9);
      doc.y = height + 14;
    };
    const figures = (entries: { label: string; value: string; note?: string }[]) => {
      const gap = 8, box = (width - gap * (entries.length - 1)) / entries.length, top = doc.y + 4;
      const note = (text?: string) => (text ? doc.font("Helvetica").fontSize(8).heightOfString(text, { width: box - 16 }) : 0);
      const height = 46 + Math.max(...entries.map((entry) => note(entry.note)));
      entries.forEach((entry, index) => {
        const x = left + index * (box + gap);
        doc.roundedRect(x, top, box, height, 4).fill("#e8f7ed");
        doc.fillColor("#5a615c").font("Helvetica").fontSize(8).text(entry.label, x + 8, top + 8, { width: box - 16, lineBreak: false });
        doc.fillColor(GREEN).font("Helvetica-Bold").fontSize(16).text(entry.value, x + 8, top + 19, { width: box - 16, lineBreak: false });
        if (entry.note) doc.fillColor("#5a615c").font("Helvetica").fontSize(8).text(entry.note, x + 8, top + 38, { width: box - 16 });
      });
      doc.fillColor("#000000").font("Helvetica").fontSize(9);
      doc.x = left;
      doc.y = top + height + 8;
    };
    const heading = (text: string) => {
      if (doc.y > bottom() - 60) doc.addPage();
      doc.moveDown(0.8).fillColor(GREEN).font("Helvetica-Bold").fontSize(13).text(text, left, doc.y, { width }).fillColor("#000000").moveDown(0.3).font("Helvetica").fontSize(9);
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
        if (bold) doc.rect(left, top, width, height).fill("#e4ebe6").fillColor("#000000");
        cells.forEach((cell, index) => {
          doc.text(cell || "", x + 3, top + 3, { width: widths[index]! - 6, align: columns[index]!.right ? "right" : "left" });
          x += widths[index]!;
        });
        doc.moveTo(left, top + height).lineTo(left + width, top + height).lineWidth(bold ? 1 : 0.3).strokeColor(bold ? GREEN : "#b8c0ba").stroke();
        doc.y = top + height;
      };
      draw(columns.map((column) => column.header), true);
      for (const entry of data) draw(entry, false);
      doc.font("Helvetica").fontSize(9);
    };

    body({ doc, left, width, banner, figures, heading, line, table });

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
  return pdfDocument(`${meta.ref} weekly report`, `${meta.ref}, revision ${meta.revision}. As submitted ${displayDate(meta.submittedAt, true)}.`, ({ doc, left, width, banner, figures, heading, line, table }) => {
    const a = report.availability;
    banner("Weekly report", `${meta.lab}   |   Week ending ${displayDate(meta.weekEnding)}   |   ${meta.ref}, revision ${meta.revision}`);
    line("Submitted", `${meta.submittedBy}, ${displayDate(meta.submittedAt, true)}`);
    line("Review", reviewLine(meta));

    figures([
      { label: "Availability", value: a.percent === null ? "No figure" : `${a.percent}%`, note: `${a.workingUnits} of ${a.eligibleUnits} units present and working` },
      { label: "Checked this week", value: `${a.checkedUnits} of ${a.eligibleUnits}`, note: `${a.carriedUnits ? `${a.carriedUnits} carried over, ` : ""}${a.unknownUnits} not checked` },
      { label: "Open issues", value: String(report.issues.length) },
      { label: "Open work orders", value: String(report.workOrders.length), note: `${report.workOrders.filter((order) => order.overdue).length} overdue` },
    ]);

    heading("Summary");
    line("Status", STATUS[report.summary.status] ?? report.summary.status);
    doc.text(report.summary.headline, left, doc.y, { width });
    for (const entry of report.summary.attention) doc.text(`•  ${entry}`, left + 8, doc.y, { width: width - 8 });
    doc.moveDown(0.3);
    doc.fillColor("#555555").text(AVAILABILITY_RULE, left, doc.y, { width }).fillColor("#000000");

    heading("Equipment and tools");
    table(
      [{ header: "Asset ID", width: 14 }, { header: "Item", width: 24 }, { header: "Units", width: 10, right: true }, { header: "Presence", width: 12 }, { header: "Condition", width: 14 }, { header: "Fault or note", width: 24 }, { header: "Checked", width: 18 }],
      findings(report).map((f) => [f.tag, f.name, f.units ? `${f.units} of ${f.registered}` : String(f.registered), f.presence, f.condition, f.note, f.checked ? `${f.checked}, ${f.by}` : ""]),
      "Nothing to inspect at this site.",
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

    if (report.inspectionNotes) {
      heading("Inspection notes");
      doc.text(report.inspectionNotes, left, doc.y, { width });
    }
    heading(report.checklist ? `Checklist: ${report.checklist.name}, version ${report.checklist.version}` : "Checklist");
    table(
      [{ header: "Check", width: 46 }, { header: "Result", width: 14 }, { header: "Note", width: 40 }],
      (report.checklist?.items ?? []).map((item) => [item.text, item.result ? RESULT[item.result]! : "Not answered", item.note ?? ""]),
      "No checklist is set up for this site.",
    );

  });
}