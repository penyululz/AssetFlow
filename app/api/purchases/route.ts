import { route } from "@/lib/server/http";
import { isUuid } from "@/lib/server/query-helpers";
import {can} from "@/lib/domain/permissions";
import {forbidden} from "@/lib/server/errors";
import { listPurchases,sharedPurchase } from "@/lib/server/purchasing/purchases";

const PAGE = 100;

/**
 * GET /api/purchases?lab=&open=1&after=&id= : purchase requests, open ones first, 100 at a time.
 */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, actor,principal }) => {
    const query = new URL(request.url).searchParams;
    const lab = query.get("lab");
    const labId = isUuid(lab) ? lab : undefined;
    const hosted=principal.kind==="account";
    const has=(permission:Parameters<typeof can>[1])=>!!labId && can(principal.grants,permission,labId);
    const review=has("purchasing.approve");
    const order=has("purchasing.order"),receive=has("purchasing.receive");
    if(hosted && !review && !order && !receive && !has("purchasing.request")) throw forbidden("Purchase unavailable.","NOT_ALLOWED");
    const id = query.get("id");
    const ids = id === null ? undefined : isUuid(id) ? [id] : [];
    const found = await listPurchases(db, actor, { labId, ids, requesterId:hosted&&!review&&has("purchasing.request")?actor.id:undefined,order:hosted&&!review&&order,receive:hosted&&!review&&receive,open: query.get("open") === "1", after: query.get("after") ?? undefined, limit: PAGE + 1 });
    const more = found.length > PAGE;
    const purchases = more ? found.slice(0, PAGE) : found;
    return {
      purchases:hosted?purchases.map(p=>sharedPurchase(p,actor.id,has("inventory.view"),has("finance.view"),order,review)):purchases,
      nextCursor: more ? purchases[PAGE - 1]!.cursor : null,
    };
  });
}