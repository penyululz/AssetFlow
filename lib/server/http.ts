import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";
import { actorFromToken, SESSION_ABSOLUTE_DAYS, type Actor } from "./auth";
import { getDb, type Db } from "./db";
import { deviceSession, type DeviceSession } from "./devices";
import { accountsRequired, localWorkspaceActor, workspaceMode } from "./local-workspace";
import { AppError, errorResponse, forbidden, sessionExpired } from "./errors";

export const SESSION_COOKIE = "lr3_session";

type Context = { db: Db; actor: Actor; request: Request };
type PublicContext = { db: Db; request: Request };

const noStore = { "Cache-Control": "no-store" };

function fail(error: unknown) {
  const { status, body } = errorResponse(error);
  return NextResponse.json(body, { status, headers: noStore });
}

/** A foreign hostname must never acquire the automatic local administrator, even after DNS rebinding. */
function checkLocalHost(head: Headers) {
  if (accountsRequired()) return;
  const host = head.get("host") ?? "";
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host)) {
    throw forbidden("Open AssetFlow using its address on this computer.", "BAD_HOST");
  }
}

/** Checks local authority on every request, and rejects writes sent by another site's page. */
async function checkOrigin(request: Request) {
  const head = await headers();
  checkLocalHost(head);
  if (request.method === "GET" || request.method === "HEAD") return;
  if (request.headers.get("sec-fetch-site") === "cross-site") throw forbidden("This request did not come from the AssetFlow page.", "BAD_ORIGIN");
  const origin = request.headers.get("origin");
  if (!origin) return; // native clients do not send Origin; browser cross-site requests were checked above
  const host = head.get("host");
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = null;
  }
  if (!host || originHost !== host) throw forbidden("This request did not come from the AssetFlow page.", "BAD_ORIGIN");
}

/** The token a paired device sends in place of a session cookie. */
async function bearer(): Promise<string | undefined> {
  const sent = (await headers()).get("authorization");
  return sent && /^Bearer\s+\S+$/i.test(sent) ? sent.replace(/^Bearer\s+/i, "") : undefined;
}

/** The paired device this request comes from, with its lease, or null when it comes from a browser. */
export async function currentDevice(db: Db = getDb()): Promise<DeviceSession | null> {
  if (!accountsRequired()) return null;
  return deviceSession(db, await bearer());
}

export async function currentActor(db: Db = getDb()): Promise<Actor | null> {
  if (!accountsRequired()) {
    checkLocalHost(await headers());
    return localWorkspaceActor(db);
  }
  // A device signs in with its own token. A token that is wrong or revoked is refused: it never falls back to a cookie.
  const deviceToken = await bearer();
  if (deviceToken) return (await deviceSession(db, deviceToken))?.actor ?? null;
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
  /**
   * `requester: true` marks a route as part of ticketing or of a person's own messages. Every other route refuses a
   * requester's account outright, so a route added later is closed to requesters until someone opens it on purpose.
   */
  options: { allowPasswordChangePending?: boolean; requester?: boolean } = {},
) {
  try {
    await checkOrigin(request);
    const db = getDb();
    const actor = await currentActor(db);
    if (!actor) throw sessionExpired();
    if (actor.role === "requester" && !options.requester) throw forbidden("Your account is for tickets. This part of AssetFlow is not open to it.", "REQUESTER");
    if (actor.mustChangePassword && !options.allowPasswordChangePending && request.method !== "GET") {
      throw new AppError(403, "PASSWORD_CHANGE_REQUIRED", "Choose your own password before making changes.");
    }
    const result = await run({ db, actor, request });
    return result instanceof NextResponse ? result : NextResponse.json(result, { headers: noStore });
  } catch (error) {
    return fail(error);
  }
}

/** A route any signed-in person may call, a requester included: ticketing, their own messages, their own password. */
export const memberRoute: typeof route = (request, run, options = {}) => route(request, run, { ...options, requester: true });

// Larger inputs (workbooks and evidence) use the separately bounded multipart reader.
export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const tooLarge = () => new AppError(413, "TOO_LARGE", "That request is too large. Send fewer changes at a time.");
  if (Number(request.headers.get("content-length")) > MAX_JSON_BODY_BYTES) throw tooLarge();
  if (!request.body) return {};
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      pieces.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(pieces, size).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function setSessionCookie(response: NextResponse, token: string) {
  // The application is reached only from this computer's own window, over 127.0.0.1. The cookie never travels on a network.
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    // A shared workspace is reached over the internet and only ever over HTTPS: its cookie is never sent in the clear.
    secure: workspaceMode() === "cloud",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_ABSOLUTE_DAYS * 24 * 60 * 60,
  });
}

export async function clientIp(): Promise<string> {
  return "local"; // every request comes from this computer
}

export type UploadLimits = { maxBodyBytes: number; maxFileBytes: number; maxFiles: number; maxFields: number; maxFieldBytes: number };

/**
 * Reads a multipart upload without ever holding more than `maxBodyBytes` of it. The body is read piece by
 * piece and the reading is stopped the moment the limit is passed, whatever length the request claimed;
 * only then is the bounded body parsed, and the number and size of its parts checked.
 */
export async function readLimitedMultipart(request: Request, limits: UploadLimits): Promise<FormData> {
  const tooLarge = () => new AppError(413, "TOO_LARGE", `That upload is too large. The limit is ${Math.floor(limits.maxFileBytes / 1024 / 1024)} MB.`);
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(type)) throw new AppError(400, "VALIDATION", "Choose a file.", [{ path: "file", message: "Choose a file." }]);
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limits.maxBodyBytes) throw tooLarge();
  if (!request.body) throw new AppError(400, "VALIDATION", "Choose a file.", [{ path: "file", message: "Choose a file." }]);
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limits.maxBodyBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    pieces.push(value);
  }
  let form: FormData;
  try {
    form = await new Response(Buffer.concat(pieces), { headers: { "content-type": type } }).formData();
  } catch {
    throw new AppError(400, "VALIDATION", "The upload could not be read. Choose the file again.", [{ path: "file", message: "The upload could not be read. Choose the file again." }]);
  }
  let files = 0;
  let fields = 0;
  for (const [, value] of form.entries()) {
    if (typeof value === "string") {
      if (++fields > limits.maxFields || Buffer.byteLength(value) > limits.maxFieldBytes) throw new AppError(400, "VALIDATION", "The upload has more in it than a file and what it is for.", [{ path: "file", message: "Send one file at a time." }]);
    } else {
      if (++files > limits.maxFiles) throw new AppError(400, "VALIDATION", "Send one file at a time.", [{ path: "file", message: "Send one file at a time." }]);
      if (value.size > limits.maxFileBytes) throw tooLarge();
    }
  }
  return form;
}
