import { route } from "@/lib/server/http";
import { recentNames, suggestNames } from "@/lib/server/assets/inventory";

export async function GET(request: Request) {
  return route(request, "unmapped", async ({ db, actor }) => {
    const typed = new URL(request.url).searchParams.get("q") ?? "";
    return { names: await suggestNames(db, typed), recent: typed.trim() ? [] : await recentNames(db, actor) };
  });
}