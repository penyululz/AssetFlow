import { listAssessments } from "@/lib/server/assessments";
import { route } from "@/lib/server/http";

/** GET /api/items/{id}/assessments?history=1 : the item's assessments, latest first. With history, superseded revisions too. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const id = (await params).id;
    const itemId = /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000";
    return { assessments: await listAssessments(db, actor, itemId, { history: new URL(request.url).searchParams.get("history") === "1" }) };
  });
}