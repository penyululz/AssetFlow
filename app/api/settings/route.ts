import { edition } from "@/lib/edition/server";
import { route } from "@/lib/server/http";
import { getSettings } from "@/lib/server/settings";

/** GET /api/settings : the settings in force. Changed only through the mutate route. */
export async function GET(request: Request) {
  return route(request, { permission: "settings.workspace" }, async (context) =>
    (await edition.read("settings", context)) ?? { settings: await getSettings(context.db) });
}
