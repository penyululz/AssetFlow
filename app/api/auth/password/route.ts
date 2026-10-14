import { changePassword } from "@/lib/server/auth";
import { readJson, memberRoute } from "@/lib/server/http";

export async function POST(request: Request) {
  return memberRoute(
    request,
    async ({ db, actor }) => {
      if (actor.localWorkspace) return { ok: true };
      const body = await readJson(request);
      await changePassword(db, actor, { current: String(body.current ?? ""), next: String(body.next ?? "") });
      return { ok: true };
    },
    { allowPasswordChangePending: true },
  );
}
