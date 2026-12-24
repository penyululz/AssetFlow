/**
 * The kinds of background work this version can do. Importing this file registers them.
 */
import "./workbooks/workbook-import";
import "./workbooks/list-import";
import { snapshot } from "./db";
import { validation } from "./errors";
import { periodName, periodToExcel, periodToPdf } from "./reports/export-period";
import { storeFile } from "./files";
import { registerJob } from "./jobs";
import { buildPeriodReport, parsePeriod } from "./reports/period";

type PeriodExport = { labId: string; from: string; to: string; format: "xlsx" | "pdf" };
registerJob<PeriodExport, never>("export.period", {
  permission: "reports.export",
  title: (payload) => `Period report ${payload.from} to ${payload.to} (${payload.format === "xlsx" ? "Excel" : "PDF"})`,
  async accept(tx, actor, payload) {
    const source = (payload ?? {}) as Record<string, unknown>;
    if (source.format !== "xlsx" && source.format !== "pdf") throw validation([{ path: "format", message: "Choose Excel or PDF." }]);
    const period = parsePeriod(source.labId, source.from, source.to);
    return { payload: { ...period, format: source.format }, labId: period.labId };
  },
  async run({ db, actor, payload, progress, guard }) {
    await progress({ done: 0, total: 2, message: "Reading the period." });
    // One consistent picture of the period, and the same permission check as the screen, made as the person who asked.
    const report = await snapshot(db, (tx) => buildPeriodReport(tx, actor, payload.labId, payload.from, payload.to));
    await progress({ done: 1, total: 2, message: "Writing the file." });
    const bytes = payload.format === "xlsx" ? await periodToExcel(report) : await periodToPdf(report);
    // The file is published only by the worker that still owns the job, for a person who may still see the lab.
    const file = await db.transaction(async (tx) => {
      const as = await guard(tx);
      return storeFile(tx, as, { name: `${periodName(report)}.${payload.format}`, bytes, purpose: "export", labId: payload.labId });
    });
    return { fileId: file.id, message: "Ready to download." };
  },
});

import {buildPreview,type ReportRange} from "./reports/report-scope";
import {previewFile} from "./reports/export-period";

registerJob<ReportRange & {format:"xlsx"|"pdf"},never>("export.scoped",{
  permission:"reports.export",
  title:p=>"Asset report "+p.from+" to "+p.to+" ("+p.format.toUpperCase()+")",
  async accept(tx,actor,payload){
    const p=(payload??{}) as Record<string,unknown>;
    const dates=parsePeriod(p.labId,p.from,p.to);
    if((p.format!=="pdf" && p.format!=="xlsx") || typeof p.finance!=="boolean")
      throw validation([{path:"format",message:"Choose a report format and columns."}]);
    return {labId:dates.labId,payload:{...dates,format:p.format,finance:p.finance}};
  },
  async run({db,actor,payload,progress,guard}){
    await progress({done:0,total:2,message:"Reading site records."});
    const report=await snapshot(db,tx=>buildPreview(tx,actor,payload));
    await progress({done:1,total:2,message:"Preparing report."});
    const bytes=await previewFile(report,payload.format);
    const file=await db.transaction(async tx=>storeFile(tx,await guard(tx),{
      name:report.lab.code+" "+payload.from+" to "+payload.to+"."+payload.format,bytes,purpose:"export",labId:payload.labId
    }));
    return {fileId:file.id,message:"Ready to download."};
  }
});
