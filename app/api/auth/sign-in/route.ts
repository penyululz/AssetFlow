import { NextResponse } from "next/server";
import { signIn } from "@/lib/server/auth";
import { clientIp, publicRoute, readJson, setSessionCookie } from "@/lib/server/http";
import { accountsRequired, localWorkspaceActor } from "@/lib/server/local-workspace";

export async function POST(request: Request) {
  return publicRoute(request, async ({ db }) => {
    if (!accountsRequired()) return { user: await localWorkspaceActor(db) };
    const body = await readJson(request);
    const { token, user } = await signIn(db, {
      login: String(body.login ?? ""),
      password: String(body.password ?? ""),
      ip: await clientIp(),
    });
    const response = NextResponse.json({ user }, { headers: { "Cache-Control": "no-store" } });
    await setSessionCookie(response, token);
    return response;
  });
}
