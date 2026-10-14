import { listDevices } from "@/lib/server/devices";
import { currentDevice, memberRoute } from "@/lib/server/http";

/** GET /api/devices : the person's paired computers (all of them for an administrator), and this device's own lease. */
export async function GET(request: Request) {
  return memberRoute(request, async ({ db, actor }) => {
    const here = await currentDevice(db);
    return { devices: await listDevices(db, actor), thisDevice: here ? { id: here.deviceId, leaseUntil: here.leaseUntil } : null };
  });
}