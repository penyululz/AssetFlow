/** Excel and PDF versions of a period report, built from the same data the screen shows. */

import { addSheet, addSummary, displayDate, pdfDocument } from "./export";
import type { PeriodReport } from "./period";

export const WEEK_STATUS: Record<string, string> = { not_started: "Not started", draft: "Started, not submitted", submitted: "Waiting for review", returned: "Returned for changes", approved: "Approved" };
const percent = (value: number | null) => (value === null ? "No figure" : `${value}%`);
const yes = (value: boolean) => (value ? "Yes" : "No");
export const periodName = (report: PeriodReport) => `${report.lab.code} ${displayDate(report.from)} to ${displayDate(report.to)}`;

/** The headline figures, as label and value, in the order every version of the report shows them. */
export function periodFacts(report: PeriodReport): [string, string | number][] {
  const { coverage, availability, equipment, issues, workOrders } = report;
  return [
    ["Site", `${report.lab.code} – ${report.lab.name}`],
    ["Period", `${displayDate(report.from)} to ${displayDate(report.to)} (${report.timeZone})`],
    ["Generated", displayDate(report.generatedAt, true)],
    ["Weeks in the period", coverage.expectedWeeks],
    ["Weeks with a submitted report", coverage.storedWeeks],
    ["Of those: approved / waiting for review / returned", `${coverage.approvedWeeks} / ${coverage.waitingWeeks} / ${coverage.returnedWeeks}`],
    ["Weeks with no submitted report", coverage.missingWeeks.length ? coverage.missingWeeks.map((week) => displayDate(week)).join(", ") : "None"],
    ["Average weekly availability", availability.meanPercent === null ? "No figure: no submitted week has one" : `${availability.meanPercent}% over ${availability.weeksCounted} submitted ${availability.weeksCounted === 1 ? "week" : "weeks"}`],
    ["Lowest week", availability.lowest ? `${availability.lowest.percent}% in the week ending ${displayDate(availability.lowest.weekEnding)}` : "No figure"],
    ["Different equipment and tool records", equipment.distinctRecords],
    ["Records checked at least once", equipment.inspectedRecords],
    ["Unit checks added up over all weeks", equipment.unitInspections],
    ["Registered units", equipment.registeredUnits === null ? "No figure" : `${equipment.registeredUnits} (week ending ${displayDate(equipment.registeredAsOf)})`],
    ["Issues: open at the start", issues.opening],
    ["Issues: reported in the period", issues.raised],
    ["Issues: reopened in the period", issues.reopened],
    ["Issues: resolved in the period", issues.resolved],
    ["Issues: came with assets moved in", issues.transferredIn],
    ["Issues: left with assets moved out", issues.transferredOut],
    ["Issues: open at the end", issues.closing],
    ["Work orders: open at the start", workOrders.opening],
    ["Work orders: created in the period", workOrders.created],
    ["Work orders: reopened in the period", workOrders.reopened],
    ["Work orders: completed in the period", workOrders.completed],
    ["Work orders: cancelled in the period", workOrders.cancelled],
    ["Work orders: came with assets moved in", workOrders.transferredIn],
    ["Work orders: left with assets moved out", workOrders.transferredOut],
    ["Work orders: open at the end", workOrders.closing],
    ["Work orders: overdue at the end", workOrders.overdueAtEnd],
    ["How to read this", "Weekly figures come only from submitted weekly reports; a week without one is a gap, not a zero. Unit checks are repeated checks of the same units and are not a count of assets. Issues and work orders are counted for the site their asset was at at the time. Ages and overdue are judged on the last day of the period. Owners, priorities and due dates are as recorded today."],
  ];
}

export async function periodToExcel(report: PeriodReport): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  book.creator = "AssetFlow";
  book.created = new Date(report.generatedAt);
  addSummary(book, "Period report", periodFacts(report));

  addSheet(
    book,
    "Weeks",
    [
      { header: "Week ending", key: "week", width: 14 }, { header: "Report", key: "ref", width: 16 }, { header: "Status", key: "status", width: 24 }, { header: "Revision", key: "revision", width: 10, numeric: true },
      { header: "Registered units", key: "registeredUnits", width: 12, numeric: true }, { header: "Checked units", key: "checkedUnits", width: 12, numeric: true },
      { header: "Working and present", key: "workingUnits", width: 12, numeric: true }, { header: "Availability (%)", key: "percent", width: 12, numeric: true }, { header: "Coverage (%)", key: "coveragePercent", width: 12, numeric: true },
    ],
    report.weeks.map((week) => ({ ...week, week: displayDate(week.weekEnding), status: WEEK_STATUS[week.status] ?? week.status })),
  );
  addSheet(
    book,
    "Assets",
    [
      { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "name", width: 32 }, { header: "Units", key: "units", width: 10, numeric: true }, { header: "Weeks checked", key: "weeksChecked", width: 12, numeric: true },
      { header: "Latest check (week ending)", key: "latest", width: 16 }, { header: "Working", key: "working", width: 10, numeric: true }, { header: "Not working or needs attention", key: "notWorking", width: 14, numeric: true },
      { header: "Missing", key: "missing", width: 10, numeric: true }, { header: "Latest note", key: "note", width: 44 },
    ],
    report.equipment.rows.map((row) => ({ ...row, latest: row.latestWeek ? displayDate(row.latestWeek) : "Not checked in the period" })),
  );
  addSheet(
    book,
    "Issues",
    [
      { header: "Issue", key: "ref", width: 12 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 }, { header: "Problem", key: "summary", width: 44 },
      { header: "First noticed", key: "first", width: 14 }, { header: "Reported in the period", key: "raised", width: 12 }, { header: "Times reopened", key: "reopened", width: 10, numeric: true },
      { header: "Times resolved", key: "resolved", width: 10, numeric: true }, { header: "Open at the end", key: "open", width: 10 }, { header: "Age at the end (days)", key: "ageDays", width: 12, numeric: true },
    ],
    report.issues.rows.map((row) => ({ ...row, first: displayDate(row.firstIdentified), raised: yes(row.raisedInPeriod), open: yes(row.openAtEnd) })),
  );
  addSheet(
    book,
    "Work orders",
    [
      { header: "Work order", key: "ref", width: 12 }, { header: "Title", key: "title", width: 40 }, { header: "Asset ID", key: "tag", width: 16 }, { header: "Item", key: "itemName", width: 30 },
      { header: "Priority", key: "priority", width: 12 }, { header: "Owner", key: "owner", width: 22 }, { header: "Created", key: "created", width: 14 }, { header: "Status at the end", key: "statusAtEnd", width: 22 },
      { header: "Finished", key: "finished", width: 14 }, { header: "Due", key: "due", width: 14 }, { header: "Overdue at the end", key: "overdue", width: 12 },
    ],
    report.workOrders.rows.map((row) => ({
      ...row, owner: row.owner ?? "Not assigned", created: displayDate(row.createdOn), finished: row.finishedOn ? displayDate(row.finishedOn) : "", due: row.dueDate ? displayDate(row.dueDate) : "No date set", overdue: yes(row.overdueAtEnd),
    })),
  );
  return Buffer.from(await book.xlsx.writeBuffer());
}

export function periodToPdf(report: PeriodReport): Promise<Buffer> {
  const name = periodName(report);
  return pdfDocument(`${name} period report`, `${name}. Generated ${displayDate(report.generatedAt, true)}.`, ({ doc, left, width, banner, figures, heading, line, table }) => {
    const { availability, coverage, issues, workOrders } = report;
    banner("Period report", `${report.lab.code} - ${report.lab.name}   |   ${displayDate(report.from)} to ${displayDate(report.to)}`);
    figures([
      { label: "Average availability", value: percent(availability.meanPercent), note: `over ${availability.weeksCounted} submitted ${availability.weeksCounted === 1 ? "week" : "weeks"}` },
      { label: "Weeks reported", value: `${coverage.storedWeeks} of ${coverage.expectedWeeks}` },
      { label: "Issues open at the end", value: String(issues.closing), note: `${issues.raised} reported, ${issues.resolved} resolved` },
      { label: "Work orders open", value: String(workOrders.closing), note: `${workOrders.overdueAtEnd} overdue` },
    ]);
    heading("Summary");
    for (const [label, value] of periodFacts(report)) line(label, String(value));

    heading("Weeks");
    table(
      [{ header: "Week ending", width: 14 }, { header: "Status", width: 22 }, { header: "Registered", width: 11, right: true }, { header: "Checked", width: 10, right: true }, { header: "Working", width: 10, right: true }, { header: "Availability", width: 12, right: true }],
      report.weeks.map((week) => [displayDate(week.weekEnding), `${WEEK_STATUS[week.status] ?? week.status}${week.revision && week.revision > 1 ? `, revision ${week.revision}` : ""}`, week.registeredUnits === null ? "" : String(week.registeredUnits), week.checkedUnits === null ? "" : String(week.checkedUnits), week.workingUnits === null ? "" : String(week.workingUnits), week.revision === null ? "" : percent(week.percent)]),
      "No week ends in this period.",
    );

    heading(`Issues (${report.issues.rows.length})`);
    doc.text(`Open at the start ${report.issues.opening} + reported ${report.issues.raised} + reopened ${report.issues.reopened} + moved in ${report.issues.transferredIn} - resolved ${report.issues.resolved} - moved out ${report.issues.transferredOut} = open at the end ${report.issues.closing}.`, left, doc.y, { width }).moveDown(0.3);
    table(
      [{ header: "Issue", width: 10 }, { header: "Item", width: 26 }, { header: "Problem", width: 30 }, { header: "First noticed", width: 13 }, { header: "In the period", width: 21 }],
      report.issues.rows.map((row) => [
        row.ref, `${row.tag} ${row.itemName}`, row.summary, displayDate(row.firstIdentified),
        [row.raisedInPeriod && "reported", row.reopened > 0 && `reopened ${row.reopened}x`, row.resolved > 0 && `resolved ${row.resolved}x`, row.openAtEnd ? `open, ${row.ageDays} days` : "not open at the end"].filter(Boolean).join("; "),
      ]),
      "No issue was open or changed in this period.",
    );

    heading(`Work orders (${report.workOrders.rows.length})`);
    doc.text(`Open at the start ${report.workOrders.opening} + created ${report.workOrders.created} + reopened ${report.workOrders.reopened} + moved in ${report.workOrders.transferredIn} - completed ${report.workOrders.completed} - cancelled ${report.workOrders.cancelled} - moved out ${report.workOrders.transferredOut} = open at the end ${report.workOrders.closing}. Overdue at the end: ${report.workOrders.overdueAtEnd}.`, left, doc.y, { width }).moveDown(0.3);
    table(
      [{ header: "Work order", width: 26 }, { header: "Item", width: 22 }, { header: "Priority", width: 9 }, { header: "Status at the end", width: 18 }, { header: "Owner", width: 12 }, { header: "Due", width: 13 }],
      report.workOrders.rows.map((row) => [`${row.ref} ${row.title}`, `${row.tag} ${row.itemName}`, row.priority, row.statusAtEnd, row.owner ?? "Not assigned", `${row.dueDate ? displayDate(row.dueDate) : "No date set"}${row.overdueAtEnd ? " (overdue)" : ""}`]),
      "No work order was open or changed in this period.",
    );

    heading(`Equipment and tools (${report.equipment.rows.length} records)`);
    table(
      [{ header: "Asset ID", width: 14 }, { header: "Item", width: 28 }, { header: "Units", width: 8, right: true }, { header: "Weeks checked", width: 12, right: true }, { header: "Latest finding", width: 38 }],
      report.equipment.rows.map((row) => [
        row.tag, row.name, String(row.units), String(row.weeksChecked),
        row.latestWeek ? `${displayDate(row.latestWeek)}: ${row.working} working${row.notWorking ? `, ${row.notWorking} not working or needing attention` : ""}${row.missing ? `, ${row.missing} missing` : ""}${row.note ? `. ${row.note}` : ""}` : "Not checked in the period",
      ]),
      "No submitted weekly report in this period lists any asset.",
    );
  });
}
import type {Preview,Section} from "./report-scope";

export async function previewFile(report:Preview,format:"xlsx"|"pdf"){
  const {lab,from,to,zone,availability}=report;
  const summary:Section={name:"Summary",columns:["Measure","Value"],rows:[
    ["Site",lab.name],["From",displayDate(from)],["Through",displayDate(to)],["Time zone",zone],
    ["Average weekly availability %",availability.meanPercent??"Unavailable"],["Weeks counted",availability.weeksCounted]
  ]};
  // Dates and statuses as every other export writes them.
  const tidy=(s:Section):Section=>({...s,rows:s.rows.map(row=>row.map((value,i)=>typeof value!=="string"?value:
    /^\d{4}-\d{2}-\d{2}$/.test(value)?displayDate(value):s.columns[i]==="Status"?value.charAt(0).toUpperCase()+value.slice(1):value))});
  const listed=report.sections.map(tidy),sections=[summary,...listed];
  if(format==="pdf") return pdfDocument("Asset report",lab.code+" / "+displayDate(from)+" to "+displayDate(to),({banner,heading,table})=>{
    banner("Asset report",lab.name+"   |   "+displayDate(from)+" to "+displayDate(to));
    for(const s of sections){
      heading(s.name);
      table(s.columns.map(header=>({header,width:/Title|Summary|Description|Value|Name/.test(header)?2:1})),
        s.rows.map(r=>r.map(String)),"No records for this period.");
    }
  });
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  addSummary(book,"Asset report",summary.rows.map(([label,value])=>[String(label),value!]));
  for(const s of listed) addSheet(book,s.name,s.columns.map((header,i)=>({header,key:String(i),width:26})),
    s.rows.map(r=>Object.fromEntries(r.map((value,i)=>[String(i),value]))));
  return Buffer.from(await book.xlsx.writeBuffer());
}
