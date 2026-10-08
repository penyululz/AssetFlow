import { route } from "@/lib/server/http";
import { listMovements } from "@/lib/server/stock";

/** Stock movements of one supply, newest first. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const id = (await params).id;
    return { movements: await listMovements(db, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000") };
  });
}