import "@/lib/server/job-kinds";
import { route } from "@/lib/server/http";
import { getJob, kick } from "@/lib/server/jobs";

/** GET /api/jobs/:id : one piece of background work, with how far it has got. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, "session", async ({ db, actor }) => {
    kick(db).catch((error: unknown) => console.error("[jobs] the worker stopped", error));
    return { job: await getJob(db, actor, (await params).id) };
  });
}
