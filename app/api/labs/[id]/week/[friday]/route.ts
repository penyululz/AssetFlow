import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { getWeek } from "@/lib/server/inspections/inspections";
import { requireWeekReader } from "@/lib/server/inspections/inspection-access";

/** One lab's inspection for the week ending on the given Friday (YYYY-MM-DD). Hosted: the site's inspectors only. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; friday: string }> }) {
  return route(request, { permission: "inspections.perform" }, async ({ db, actor, principal }) => {
    const { id, friday } = await params;
    const labId = /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000";
    requireWeekReader(principal, labId, true);
    return snapshot(db, (tx) => getWeek(tx, actor, labId, friday));
  });
}
