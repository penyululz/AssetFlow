import { route } from "@/lib/server/http";
import { listChecklistTemplates } from "@/lib/server/reports";

/** The checklist versions in use now (one per lab, plus the shared one). Administrators only. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => ({ templates: await listChecklistTemplates(db, actor) }));
}