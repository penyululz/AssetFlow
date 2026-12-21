import { route } from "@/lib/server/http";
import { listChecklistTemplates } from "@/lib/server/reports/reports";

/** The checklist versions in use now (one per lab, plus the shared one). */
export async function GET(request: Request) {
  return route(request, {permission:"reference.manage"}, async ({ db, actor }) => ({ templates: await listChecklistTemplates(db, actor) }));
}