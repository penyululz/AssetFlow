import { route } from "@/lib/server/http";
import { buildPeriodReport, parsePeriod } from "@/lib/server/period";

/** GET /api/reports/period?lab=&from=&to= : a lab's report for a month or any period of up to a year. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const { labId, from, to } = parsePeriod(query.get("lab"), query.get("from"), query.get("to"));
    return { report: await buildPeriodReport(db, actor, labId, from, to) };
  });
}