import { notFound } from "@/lib/server/errors";
import { memberRoute } from "@/lib/server/http";
import { lookupMutation } from "@/lib/server/mutations";

/** "Did my save go through?" 200 with the original result, or 404 when nothing was saved. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return memberRoute(request, async ({ db, actor }) => {
    const found = await lookupMutation(db, actor, (await params).id);
    if (!found) throw notFound("That save did not reach the host.");
    return found;
  });
}
