import { visibleLabs } from "@/lib/server/access";
import { route } from "@/lib/server/http";
import { listUsers } from "@/lib/server/users";

export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => ({
    users: await listUsers(db, actor),
    labs: await visibleLabs(db, actor),
  }));
}
