import { route } from "@/lib/server/http";
import { getRevision } from "@/lib/server/reports/reports";
import { inspectionLab, requireWeekReader } from "@/lib/server/inspections/inspection-access";

/** GET /api/reports/{inspectionId}?revision= : one stored revision, exactly as submitted. Hosted: that site's inspectors and reviewers. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, "session", async ({ db, actor, principal }) => {
    const raw = (await params).id;
    const id = /^[0-9a-f-]{36}$/i.test(raw) ? raw : "00000000-0000-0000-0000-000000000000";
    if (principal.kind === "account") requireWeekReader(principal, await inspectionLab(db, id));
    const revision = Number(new URL(request.url).searchParams.get("revision") ?? 0);
    const { meta, report } = await getRevision(db, actor, id, Number.isInteger(revision) && revision > 0 ? revision : undefined);
    // The fuller record kept for the Excel file is not shown on screen, so it is not sent to it.
    const { details: _details, ...shown } = report;
    return { meta, report: shown };
  });
}
