import { sql } from "drizzle-orm";
import { rows } from "@/lib/server/db";
import { isUuid } from "@/lib/server/query-helpers";
import { forbidden } from "@/lib/server/errors";
import { requirePermission } from "@/lib/server/principal";
import type { Actor } from "@/lib/server/auth";
import type { Db } from "@/lib/server/db";
import { finishPreview, getAudit, getAuditRoom, getAuditSummary, listAudits } from "@/lib/server/inspections/asset-audits";
import { validation } from "@/lib/server/errors";
import { route } from "@/lib/server/http";

/** The reads of one audit, by `view`. A new read of an audit is one more entry here. */
const views: Record<string, (db: Db, actor: Actor, id: string, params: URLSearchParams,scoped:boolean) => Promise<unknown>> = {
  detail: async (db, actor, id) => ({ audit: await getAudit(db, actor, id) }),
  summary: async (db, actor, id,_params,scoped) => ({ summary: await getAuditSummary(db, actor, id,scoped) }),
  "finish-preview": async (db, actor, id) => ({ preview: await finishPreview(db, actor, id) }),
};

/**
 * GET /api/audits[?labId=] : audits, newest first.
 * GET /api/audits?id=       : one audit with its rooms and counts.
 * GET /api/audits?id=&view=summary        : the audit's counts and each room's lists by result.
 * GET /api/audits?id=&view=finish-preview : the rooms not marked done, for the confirmation before finishing.
 * GET /api/audits?id=&room= : one room of an audit, its expected items and what was recorded there.
 */
export async function GET(request: Request) {
  return route(request, {permission:"audits.perform"}, async ({ db, actor,principal }) => {
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    const scoped=principal.kind==="account";
    if(scoped){
      const lab=id && isUuid(id)?rows<{lab:string}>(await db.execute(sql`select lab_id as lab from audits where id=${id}`))[0]?.lab:
        id?null:params.get("labId");
      if(!lab || !isUuid(lab)) throw forbidden("Choose a site.");
      requirePermission(principal,"audits.perform",lab);
      requirePermission(principal,"inventory.view",lab);
    }
    if (!id) return { audits: await listAudits(db, actor, { labId: params.get("labId") ?? undefined }) };
    const room = params.get("room");
    if (room) return { room: await getAuditRoom(db, actor, id, room,scoped) };
    const view = params.get("view") ?? "detail";
    const read = Object.hasOwn(views, view) ? views[view] : undefined;
    if (!read) throw validation([{ path: "view", message: "This view of an audit is not supported." }]);
    return read(db, actor, id, params,scoped);
  });
}
