import { route } from "@/lib/server/http";
import { getSettings } from "@/lib/server/settings";

/** GET /api/settings : the settings in force. Readable by everyone signed in; only administrators can change them. */
export async function GET(request: Request) {
  return route(request, async ({ db }) => ({ settings: await getSettings(db) }));
}