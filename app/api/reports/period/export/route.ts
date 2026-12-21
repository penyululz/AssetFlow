import { NextResponse } from "next/server";
import { validation } from "@/lib/server/errors";
import { periodToExcel, periodToPdf } from "@/lib/server/reports/export-period";
import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { buildPeriodReport, parsePeriod } from "@/lib/server/reports/period";

/** GET /api/reports/period/export?lab=&from=&to=&format=xlsx|pdf : the same report as the screen, after the same permission check. */
export async function GET(request: Request) {
  return route(request, "unmapped", async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const format = query.get("format");
    if (format !== "xlsx" && format !== "pdf") throw validation([{ path: "format", message: "Choose Excel or PDF." }]);
    const { labId, from, to } = parsePeriod(query.get("lab"), query.get("from"), query.get("to"));
    const report = await snapshot(db, (tx) => buildPeriodReport(tx, actor, labId, from, to));
    const body = format === "xlsx" ? await periodToExcel(report) : await periodToPdf(report);
    const name = `${report.lab.code}-${from}-to-${to}.${format}`.replace(/[^A-Za-z0-9._-]/g, "_");
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  });
}