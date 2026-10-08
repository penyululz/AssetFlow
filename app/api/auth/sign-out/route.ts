import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { signOut } from "@/lib/server/auth";
import { publicRoute, SESSION_COOKIE } from "@/lib/server/http";

export async function POST(request: Request) {
  return publicRoute(request, async ({ db }) => {
    await signOut(db, (await cookies()).get(SESSION_COOKIE)?.value);
    const response = NextResponse.json({ ok: true });
    response.cookies.delete(SESSION_COOKIE);
    return response;
  });
}
