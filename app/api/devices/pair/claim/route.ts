import { claimPairing } from "@/lib/server/devices";
import { AppError } from "@/lib/server/errors";
import { publicRoute, readJson } from "@/lib/server/http";
import { accountsRequired } from "@/lib/server/local-workspace";

/** POST /api/devices/pair/claim { pairingId, code } : "waiting" until the code is approved, then the device's token, once. */
export async function POST(request: Request) {
  return publicRoute(request, async ({ db }) => {
    if (!accountsRequired()) throw new AppError(404, "NOT_FOUND", "This copy of AssetFlow is a local workspace. There is nothing to pair with.");
    const body = await readJson(request);
    return claimPairing(db, { pairingId: body.pairingId, code: body.code });
  });
}