import { headers } from "next/headers";
import { NextResponse } from "next/server";
import type { Permission } from "@/lib/domain/permissions";
import { gate, type Resolved } from "@/lib/edition/request";
import type { Actor } from "./auth";
import { getDb, type Db } from "./db";
import type { Where } from "./local-gate";
import { labsWhere, requireAnywhere, type Principal } from "./principal";
import { AppError, errorResponse, forbidden } from "./errors";

/**
 * What a route needs before it runs (spec 5.2 step 4):
 * - "session": anyone signed in (in standalone, the local operator);
 * - "unmapped": not yet checked for hosted use, so refused in a hosted workspace and allowed in standalone;
 * - { permission }: that permission held at one site at least; the handler narrows lists with `labs()`.
 * The readiness check alone uses `publicRoute`.
 */
export type Need = "session" | "unmapped" | { permission: Permission };

type Context = {
  where: Where;
  db: Db;
  actor: Actor;
  principal: Principal;
  request: Request;
  labs: (permission: Permission) => "all" | string[];
  /** The CSRF token for this session as it stands after this request (renewed or not); null in standalone. */
  csrf: string | null;
};

const noStore = { "Cache-Control": "private, no-store" };

function fail(error: unknown) {
  const { status, body } = errorResponse(error);
  return NextResponse.json(body, { status, headers: noStore });
}

/** Who is asking, after the host check. Pages and other server code start here; API routes use `route`. */
export async function currentPrincipal(db: Db = getDb()): Promise<Principal> {
  const head = await headers();
  const resolved = await gate.resolve(db, head, gate.where(head, null), true, null);
  return resolved!.principal;
}

/** The person a change is recorded against. Kept for callers that need only that. */
export async function currentActor(db: Db = getDb()): Promise<Actor> {
  return (await currentPrincipal(db)).actor;
}

/** The handler's answer, never cached. The edition adds what the person's own browser must keep, if anything. */
function respond(result: unknown, renewed: Resolved["renewed"]) {
  const response = result instanceof NextResponse ? result : NextResponse.json(result, { headers: noStore });
  response.headers.set("Cache-Control", "private, no-store");
  gate.renew(response, renewed);
  return response;
}

/** Every API route: the checkpoint of spec 5.2, in order, then the handler. */
export async function route(request: Request, need: Need, run: (context: Context) => Promise<NextResponse | unknown>) {
  let head: Headers | null = null;
  let renewed: Resolved["renewed"] = null;
  try {
    head = await headers();
    const where = gate.where(head, new URL(request.url).pathname);
    gate.origin(request, head, where);
    const db = getDb();
    const resolved = (await gate.resolve(db, head, where, true, request))!;
    const { principal } = resolved;
    renewed = resolved.renewed;
    if (principal.kind === "account" && need === "unmapped") throw forbidden("This part of AssetFlow is not available in a shared workspace yet.", "NOT_YET_AVAILABLE");
    if (typeof need === "object") requireAnywhere(principal, need.permission);
    const csrf = gate.csrf(head, principal, renewed);
    const result = await run({ where, db, actor: principal.actor, principal, request, labs: (permission) => labsWhere(principal, permission), csrf });
    return respond(result, renewed);
  } catch (error) {
    const response = fail(error);
    if (error instanceof AppError && head) gate.refused(response, error, head);
    // Renewal already invalidated the incoming cookie, even if the handler refused the request.
    return respond(response, renewed);
  }
}

/**
 * The readiness check, and an edition's ways to start a session: answers without a session, and must return nothing
 * about the workspace. In standalone it still opens the local workspace, which is how a first start creates it.
 */
export async function publicRoute(request: Request, run: (context: { db: Db; principal: Principal | null; request: Request; where: Where }) => Promise<NextResponse | unknown>) {
  try {
    const head = await headers();
    const path = new URL(request.url).pathname;
    const where = gate.where(head, path);
    gate.origin(request, head, where);
    const db = getDb();
    if (request.method === "GET" && path === "/api/ready" && (await gate.readyWithoutOpening(db)))
      return respond(await run({ db, principal: null, request, where }), null);
    const resolved = await gate.resolve(db, head, where, false, null);
    return respond(await run({ db, principal: resolved?.principal ?? null, request, where }), null);
  } catch (error) {
    return fail(error);
  }
}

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
