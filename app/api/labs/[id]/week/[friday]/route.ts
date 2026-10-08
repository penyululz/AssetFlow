import { snapshot } from "@/lib/server/db";
import { route } from "@/lib/server/http";
import { getWeek } from "@/lib/server/inspections";

/** One lab's inspection for the week ending on the given Friday (YYYY-MM-DD). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; friday: string }> }) {
  return route(request, async ({ db, actor }) => {
    const { id, friday } = await params;
    return snapshot(db, (tx) => getWeek(tx, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000", friday));
  });
}