import { route } from "@/lib/server/http";
import { revealLicenceKey } from "@/lib/server/licences";

/**
 * POST /api/licences/{id}/key : the stored key, for people who may change the lab's records.
 * A POST, not a GET, because every read is written to the audit trail and must never be cached or prefetched.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => {
    const id = (await params).id;
    return db.transaction((tx) => revealLicenceKey(tx, actor, /^[0-9a-f-]{36}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000"));
  });
}