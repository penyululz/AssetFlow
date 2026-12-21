import { NextResponse } from "next/server";
import { edition } from "@/lib/edition/server";
import { validation } from "@/lib/server/errors";
import { reportToExcel, reportToPdf } from "@/lib/server/reports/export";
import { route } from "@/lib/server/http";
import { getRevision } from "@/lib/server/reports/reports";

/**
 * GET /api/reports/{inspectionId}/export?format=xlsx|pdf&revision=
 * The file is built from the stored revision, after the same permission check as viewing it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, "session", async ({ db, actor, principal }) => {
    const id = (await params).id;
    const query = new URL(request.url).searchParams;
    const format = query.get("format");
    const revision = Number(query.get("revision") ?? 0);
    if (format !== "xlsx" && format !== "pdf") throw validation([{ path: "format", message: "Choose Excel or PDF." }]);
    const check = () => edition.checkReportExport(db, principal, id);
    await check();
    const { meta, report } = await getRevision(db, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000", Number.isInteger(revision) && revision > 0 ? revision : undefined);
    const body = format === "xlsx" ? await reportToExcel(meta, report) : await reportToPdf(meta, report);
    await check();
    const name = `${meta.ref}-revision-${meta.revision}.${format}`.replace(/[^A-Za-z0-9._-]/g, "_");
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  });
}