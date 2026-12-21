import { getFinance, listReplacements } from "@/lib/server/assets/finance";
import { route } from "@/lib/server/http";
import {getSettings} from "@/lib/server/settings";
import {can} from "@/lib/domain/permissions";
import { validation } from "@/lib/server/errors";

// GET /api/finance?item=...&asOf=YYYY-MM-DD&revision=...
// GET /api/finance?view=replacements&lab=...&from=YYYY-MM-DD&through=YYYY-MM-DD
export async function GET(request: Request) {
  return route(request, { permission: "finance.view" }, async ({ db, actor,principal }) => {
    const { view, ...query } = Object.fromEntries(new URL(request.url).searchParams);
    if (view === "replacements") return listReplacements(db, actor, query,principal);
    if (view !== undefined || !query.item) throw validation([{ path: "item", message: "Choose an item or the replacement list." }]);
    const current=await getFinance(db, actor, {
      ...query, item: query.item, revision: query.revision === undefined ? undefined : Number(query.revision),
    },principal);
    return {...current,edit:principal.kind==="local" || can(principal.grants,"finance.edit",current.asset.labId),defaultCurrency:(await getSettings(db)).defaultCurrency};
  });
}
