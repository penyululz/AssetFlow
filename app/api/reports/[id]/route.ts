import { route } from "@/lib/server/http";
import { getRevision } from "@/lib/server/reports";

/** GET /api/reports/{inspectionId}?revision= : one stored revision, exactly as submitted. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const id = (await params).id;
    const revision = Number(new URL(request.url).searchParams.get("revision") ?? 0);
    return getRevision(db, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000", Number.isInteger(revision) && revision > 0 ? revision : undefined);
  });
}