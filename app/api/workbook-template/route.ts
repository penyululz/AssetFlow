import { NextResponse } from "next/server";
import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { templateFor } from "@/lib/server/workbook-template";

/** GET /api/workbook-template?week=YYYY-MM-DD[&lab=<id>] : the workbook to fill in for that week, blank or with that lab's assets listed. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const { bytes, name } = await snapshot(db, (tx) => templateFor(tx, actor, { labId: query.get("lab") || null, week: query.get("week") ?? "" }));
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
