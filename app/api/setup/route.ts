import { NextResponse } from "next/server";
import { signIn } from "@/lib/server/auth";
import { clientIp, publicRoute, readJson, setSessionCookie } from "@/lib/server/http";
import { needsSetup, runSetup } from "@/lib/server/setup";
import { accountsRequired, localWorkspaceActor } from "@/lib/server/local-workspace";

export async function GET(request: Request) {
  return publicRoute(request, async ({ db }) => ({ needsSetup: await needsSetup(db) }));
}

/** First run only. Creates the organisation and its administrator, then signs them in. */
export async function POST(request: Request) {
  return publicRoute(request, async ({ db }) => {
    if (!accountsRequired()) return { user: await localWorkspaceActor(db) };
    const body = await readJson(request);
    const input = {
      organisationName: String(body.organisationName ?? ""),
      name: String(body.name ?? ""),
      login: String(body.login ?? ""),
      password: String(body.password ?? ""),
    };
    await runSetup(db, input);
    const { token, user } = await signIn(db, { login: input.login, password: input.password, ip: await clientIp() });
    const response = NextResponse.json({ user });
    await setSessionCookie(response, token);
    return response;
  });
}
