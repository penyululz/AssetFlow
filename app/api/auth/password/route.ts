import { changePassword } from "@/lib/server/auth";
import { readJson, route } from "@/lib/server/http";

export async function POST(request: Request) {
  return route(
    request,
    async ({ db, actor }) => {
      const body = await readJson(request);
      await changePassword(db, actor, { current: String(body.current ?? ""), next: String(body.next ?? "") });
      return { ok: true };
    },
    { allowPasswordChangePending: true },
  );
}
