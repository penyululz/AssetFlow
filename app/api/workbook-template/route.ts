import {requirePermission} from "@/lib/server/principal";
import {can} from "@/lib/domain/permissions";
import {forbidden} from "@/lib/server/errors";
import { NextResponse } from "next/server";
import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { templateFor } from "@/lib/server/workbooks/workbook-template";

/** GET /api/workbook-template?week=YYYY-MM-DD[&lab=<id>] : the workbook to fill in for that week, blank or with that lab's assets listed. */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, actor,principal }) => {
    const query = new URL(request.url).searchParams;
    const site=principal.kind==="account"?query.get("site")||query.get("lab")||undefined:undefined;
    if(principal.kind==="account"){
      if(!site || (query.get("lab") && query.get("lab")!==site)) throw forbidden("Choose one site.");
      for(const key of ["inventory.view","inspections.perform","imports.run"] as const) requirePermission(principal,key,site);
    }
    const { bytes, name } = await snapshot(db, (tx) => templateFor(tx, actor, { site,hidePeople:!!site && !can(principal.grants,"people.view",null),labId: query.get("lab") || null, week: query.get("week") ?? "" }));
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
