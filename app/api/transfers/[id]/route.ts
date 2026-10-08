import { route } from "@/lib/server/http";
import { getTransfer } from "@/lib/server/transfers";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, async ({ db, actor }) => ({ transfer: await getTransfer(db, actor, (await params).id) }));
}