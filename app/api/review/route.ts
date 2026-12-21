import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { reportHistoryPage, reviewQueue } from "@/lib/server/reports/reports";
import { weekSites } from "@/lib/server/inspections/inspection-access";

/**
 * GET /api/review?after= : weeks waiting for a decision, and submitted reports the person may see,
 * 100 at a time, newest first. Pass the returned nextCursor as `after` for the next page.
 * Hosted: the queue lists the sites the person reviews, the history the sites they inspect or review.
 */
export async function GET(request: Request) {
  return route(request, "session", ({ db, actor, principal }) =>
    snapshot(db, async (tx) => {
      const after = new URL(request.url).searchParams.get("after") ?? undefined;
      const lab=new URL(request.url).searchParams.get("lab");
      function sites(review:boolean){
        const ids=weekSites(principal,review);
        if(!lab || principal.kind==="local") return ids;
        return (ids==="all" ? /^[0-9a-f-]{36}$/i.test(lab) : ids.includes(lab)) ? [lab] : [];
      }
      const page = await reportHistoryPage(tx, actor, after, sites(false));
      return { queue: after ? [] : await reviewQueue(tx, actor, sites(true)), history: page.rows, nextCursor: page.nextCursor };
    }),
  );
}
