import { route } from "@/lib/server/http";
import {can} from "@/lib/domain/permissions";
import {isUuid} from "@/lib/server/query-helpers";
import {listReference} from "@/lib/server/reference";
import { licenceAccess,safeLicence,listLicences } from "@/lib/server/purchasing/licences";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
const ids = (value: string | null) => (value ? value.split(",").filter((entry) => /^[0-9a-f-]{36}$/i.test(entry)).slice(0, 20) : undefined);

/**
 * GET /api/licences?lab=&q=&status=&expiring=&item=&archived=1&after=
 * Licences of the labs the person may see, by name, 100 at a time. `expiring` is a number of days.
 * Keys are never included.
 */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, actor, principal }) => {
    const query = new URL(request.url).searchParams;
    const lab=query.get("lab");
    await licenceAccess(db,principal,isUuid(lab)?lab:null);
    const money=principal.kind==="local" || can(principal.grants,"finance.view",lab);
    if(query.get("choices")==="1") return {options:(await listReference(db,actor,{})).filter(o=>o.field.startsWith("license."))};
    const expiring = Number(query.get("expiring"));
    const found = await listLicences(db, actor, {
      hidePurchase:!money,labId: id(query.get("lab")),
      q: query.get("q") ?? undefined,
      statusIds: ids(query.get("status")),
      expiringWithinDays: query.get("expiring") && Number.isInteger(expiring) && expiring >= 0 && expiring <= 3650 ? expiring : undefined,
      itemId: id(query.get("item")),
      archived: query.get("archived") === "1",
      after: query.get("after") ?? undefined,
      limit: PAGE + 1,
    });
    const more = found.length > PAGE;
    const licences = more ? found.slice(0, PAGE) : found;
    return { licences:licences.map(l=>safeLicence(l,money)), nextCursor: more ? licences[PAGE - 1]!.cursor : null };
  });
}