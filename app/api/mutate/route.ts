import { readJson, route } from "@/lib/server/http";
import { executeMutation } from "@/lib/server/mutations";

/** The single write endpoint. Body: { action, requestId, payload }. */
export async function POST(request: Request) {
  return route(request, async ({ db, actor }) => {
    const body = await readJson(request);
    return executeMutation(db, actor, {
      action: body.action as string,
      requestId: body.requestId as string,
      payload: body.payload,
    });
  });
}
