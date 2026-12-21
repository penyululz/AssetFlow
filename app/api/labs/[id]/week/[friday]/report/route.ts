import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { buildWeekReport, reportHistory } from "@/lib/server/reports/reports";
import { requireWeekReader } from "@/lib/server/inspections/inspection-access";

/** The week's report as it stands now (preview), with what blocks submission, and its submitted revisions. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; friday: string }> }) {
  return route(request, "session", async ({ db, actor, principal }) => {
    const { id, friday } = await params;
    const labId = /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000";
    requireWeekReader(principal, labId);
    // The preview and its revisions are read from one committed state of the database.
    return snapshot(db, async (tx) => ({ report: await buildWeekReport(tx, actor, labId, friday), revisions: await reportHistory(tx, actor, labId, { weekEnding: friday }) }));
  });
}
