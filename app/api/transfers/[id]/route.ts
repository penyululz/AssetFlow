import { route } from "@/lib/server/http";
import { getTransfer, transferScope } from "@/lib/server/movements/transfers";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, "session", async ({ db, actor, principal }) => ({ transfer: await getTransfer(db, actor, (await params).id,transferScope(principal,new URL(request.url).searchParams.get("lab")).where) }));
}