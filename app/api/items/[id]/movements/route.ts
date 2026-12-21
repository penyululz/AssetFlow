import { route } from "@/lib/server/http";
import { listMovements } from "@/lib/server/assets/stock";

/** Stock movements of one supply, newest first. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, {permission:"inventory.view"}, async ({ db, actor, principal }) => {
    const id = (await params).id;
    return db.transaction(async tx=>({
      movements:await listMovements(tx,actor,/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id : "00000000-0000-0000-0000-000000000000",principal)
    }),{isolationLevel:"repeatable read"});
  });
}