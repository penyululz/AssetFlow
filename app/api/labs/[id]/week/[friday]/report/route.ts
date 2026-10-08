import { route } from "@/lib/server/http";
import { buildWeekReport, reportHistory } from "@/lib/server/reports";

/** The week's report as it stands now (preview), with what blocks submission, and its submitted revisions. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; friday: string }> }) {
  return route(request, async ({ db, actor }) => {
    const { id, friday } = await params;
    const labId = /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000";
    const report = await buildWeekReport(db, actor, labId, friday);
    const revisions = (await reportHistory(db, actor, labId)).filter((entry) => entry.weekEnding === friday);
    return { report, revisions };
  });
}