import { readJson, route } from "@/lib/server/http";
import { edition } from "@/lib/edition/server";
import { kick } from "@/lib/server/jobs";
import { executeMutation } from "@/lib/server/mutations";

/**
 * The single write endpoint. Body: { action, requestId, payload }. It needs a session only: each kind of save declares
 * its own permission and site, checked inside the save (lib/server/mutations.ts).
 */
export async function POST(request: Request) {
  return route(request, "session", async ({ db, principal }) => {
    const body = await readJson(request);
    edition.checkSave(principal, body);
    const result = await executeMutation(db, principal, {
      action: body.action as string,
      requestId: body.requestId as string,
      payload: body.payload,
    });
    // The job's row is committed by now, so the worker that is woken here is sure to find it.
    if (body.action === "job.start") kick(db).catch((error: unknown) => console.error("[jobs] the worker stopped", error));
    return result;
  });
}
