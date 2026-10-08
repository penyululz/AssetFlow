import { route } from "@/lib/server/http";
import { suggestNames } from "@/lib/server/inventory";

export async function GET(request: Request) {
  return route(request, async ({ db }) => ({
    names: await suggestNames(db, new URL(request.url).searchParams.get("q") ?? ""),
  }));
}
