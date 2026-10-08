import "@/lib/server/job-kinds";
import { route } from "@/lib/server/http";
import { getJob, kick } from "@/lib/server/jobs";

/** GET /api/jobs/:id : one piece of background work, with how far it has got. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    void kick(db);
    return { job: await getJob(db, actor, (await params).id) };
  });
}
