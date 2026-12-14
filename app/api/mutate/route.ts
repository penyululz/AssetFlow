import { readJson, memberRoute } from "@/lib/server/http";
import { kick } from "@/lib/server/jobs";
import { executeMutation } from "@/lib/server/mutations";

/** The single write endpoint. Body: { action, requestId, payload }. */
export async function POST(request: Request) {
  return memberRoute(request, async ({ db, actor }) => {
    const body = await readJson(request);
    const result = await executeMutation(db, actor, {
      action: body.action as string,
      requestId: body.requestId as string,
      payload: body.payload,
    });
    // The job's row is committed by now, so the worker that is woken here is sure to find it.
    if (body.action === "job.start") kick(db).catch((error: unknown) => console.error("[jobs] the worker stopped", error));
    return result;
  });
}
