/**
 * The kinds of background work this version can do. Importing this file registers them.
 */
import "./workbook-import";
import { snapshot } from "./db";
import { validation } from "./errors";
import { periodName, periodToExcel, periodToPdf } from "./export-period";
import { storeFile } from "./files";
import { requireLabRead } from "./inventory";
import { registerJob } from "./jobs";
import { buildPeriodReport, parsePeriod } from "./period";

type PeriodExport = { labId: string; from: string; to: string; format: "xlsx" | "pdf" };
registerJob<PeriodExport, never>("export.period", {
  title: (payload) => `Period report ${payload.from} to ${payload.to} (${payload.format === "xlsx" ? "Excel" : "PDF"})`,
  async accept(tx, actor, payload) {
    const source = (payload ?? {}) as Record<string, unknown>;
    if (source.format !== "xlsx" && source.format !== "pdf") throw validation([{ path: "format", message: "Choose Excel or PDF." }]);
    const period = parsePeriod(source.labId, source.from, source.to);
    await requireLabRead(tx, actor, period.labId);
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
      await requireLabRead(tx, as, payload.labId);
      return storeFile(tx, as, { name: `${periodName(report)}.${payload.format}`, bytes, purpose: "export", labId: payload.labId });
    });
    return { fileId: file.id, message: "Ready to download." };
  },
});
