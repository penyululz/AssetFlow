import "@/lib/server/job-kinds";
import { route } from "@/lib/server/http";
import { kick, listJobs } from "@/lib/server/jobs";

/** GET /api/jobs : the background work the person asked for (an administrator sees everyone's). Looking also wakes the worker. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    kick(db).catch((error: unknown) => console.error("[jobs] the worker stopped", error));
    return { jobs: await listJobs(db, actor) };
  });
}
