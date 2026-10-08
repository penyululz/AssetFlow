import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";
import { actorFromToken, SESSION_ABSOLUTE_DAYS, type Actor } from "./auth";
import { getDb, type Db } from "./db";
import { AppError, errorResponse, forbidden, sessionExpired } from "./errors";

export const SESSION_COOKIE = "lr3_session";

type Context = { db: Db; actor: Actor; request: Request };
type PublicContext = { db: Db; request: Request };

const noStore = { "Cache-Control": "no-store" };

function fail(error: unknown) {
  const { status, body } = errorResponse(error);
  return NextResponse.json(body, { status, headers: noStore });
}

/** Rejects a state-changing request that a page on another site sent. */
async function checkOrigin(request: Request) {
  if (request.method === "GET" || request.method === "HEAD") return;
  const origin = request.headers.get("origin");
  if (!origin) return; // non-browser client: it has no ambient cookies to abuse
  const head = await headers();
  const host = head.get("x-forwarded-host") ?? head.get("host");
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = null;
  }
  if (!host || originHost !== host) throw forbidden("This request did not come from the Asset Management page.", "BAD_ORIGIN");
}

export async function currentActor(db: Db = getDb()): Promise<Actor | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return actorFromToken(db, token);
}

/** A route anyone may call (sign-in, first-run setup). */
export async function publicRoute(request: Request, run: (context: PublicContext) => Promise<NextResponse | unknown>) {
  try {
    await checkOrigin(request);
    const result = await run({ db: getDb(), request });
    return result instanceof NextResponse ? result : NextResponse.json(result, { headers: noStore });
  } catch (error) {
    return fail(error);
  }
}

/** A route that needs a signed-in user. The session is rechecked on every call. */
export async function route(
  request: Request,
  run: (context: Context) => Promise<NextResponse | unknown>,
  options: { allowPasswordChangePending?: boolean } = {},
) {
  try {
    await checkOrigin(request);
    const db = getDb();
    const actor = await currentActor(db);
    if (!actor) throw sessionExpired();
    if (actor.mustChangePassword && !options.allowPasswordChangePending && request.method !== "GET") {
      throw new AppError(403, "PASSWORD_CHANGE_REQUIRED", "Choose your own password before making changes.");
    }
    const result = await run({ db, actor, request });
    return result instanceof NextResponse ? result : NextResponse.json(result, { headers: noStore });
  } catch (error) {
    return fail(error);
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function setSessionCookie(response: NextResponse, token: string) {
  const head = await headers();
  const secure = (head.get("x-forwarded-proto") ?? "http") === "https";
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_ABSOLUTE_DAYS * 24 * 60 * 60,
  });
}

export async function clientIp(): Promise<string> {
  const head = await headers();
  return head.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}
