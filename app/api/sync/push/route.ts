import { kickEmail } from "@/lib/server/email";
import { memberRoute, readJson } from "@/lib/server/http";
import { workspaceMode } from "@/lib/server/local-workspace";
import { syncPush } from "@/lib/server/sync";

/** POST /api/sync/push { operations, resolved? } : changes made offline, each acknowledged on its own. */
export async function POST(request: Request) {
  return memberRoute(request, async ({ db, actor }) => {
    const body = await readJson(request);
    const answer = await syncPush(db, actor, { operations: body.operations, resolved: body.resolved });
    if (workspaceMode() === "cloud") kickEmail(db);
    return answer;
  });
}
