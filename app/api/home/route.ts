import { edition } from "@/lib/edition/server";
import { homeSummary } from "@/lib/server/home";
import { route } from "@/lib/server/http";

export async function GET(request: Request) {
  return route(request, "session", async (context) =>
    (await edition.read("home", context)) ?? homeSummary(context.db, context.actor, context.labs("inventory.view")));
}
