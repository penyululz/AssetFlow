import { edition } from "@/lib/edition/server";
import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { buildPeriodReport, parsePeriod } from "@/lib/server/reports/period";

/** GET /api/reports/period?lab=&from=&to= : a lab's report for a month or any period of up to a year. */
export async function GET(request: Request) {
  return route(request, "session", async (context) => {
    const { db, actor } = context;
    const shared = await edition.read("period-report", context);
    if (shared) return shared;
    const query = new URL(request.url).searchParams;
    const { labId, from, to } = parsePeriod(query.get("lab"), query.get("from"), query.get("to"));
    // Every part of the report is read from one committed state of the database, so they cannot disagree.
    return { report: await snapshot(db, (tx) => buildPeriodReport(tx, actor, labId, from, to)) };
  });
}