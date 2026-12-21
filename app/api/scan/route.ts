import { route } from "@/lib/server/http";
import { lookupCode } from "@/lib/server/assets/scan";

/** GET /api/scan?code= : the item a scanned or typed code names, or `{ match: null }`. */
export async function GET(request: Request) {
  return route(request, { permission: "inventory.view" }, async ({ db, actor, labs }) => {
    const code = new URL(request.url).searchParams.get("code") ?? "";
    return { match: await lookupCode(db, actor, code.slice(0, 200), labs("inventory.view")) };
  });
}
