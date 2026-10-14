import { startPairing } from "@/lib/server/devices";
import { AppError } from "@/lib/server/errors";
import { publicRoute, readJson } from "@/lib/server/http";
import { accountsRequired } from "@/lib/server/local-workspace";

/** POST /api/devices/pair { name } : a device asks to be paired and is given a short code to show. */
export async function POST(request: Request) {
  return publicRoute(request, async ({ db }) => {
    // A local workspace has no accounts to pair with.
    if (!accountsRequired()) throw new AppError(404, "NOT_FOUND", "This copy of AssetFlow is a local workspace. There is nothing to pair with.");
    return startPairing(db, { name: (await readJson(request)).name });
  });
}