"use client";

import { clearAllDrafts } from "./drafts";

export type Session = { username: string; name: string; csrf: string; expiresAt: number; permissions: Record<string,string[]> };
let session: Session | null = null;
let generation = 0;
const pending = new Set<AbortController>();
const identity = (s: Session) => JSON.stringify([s.username, s.permissions]);
export function clearSession() {
  session = null;
  generation++;
  for (const controller of pending) controller.abort();
  pending.clear();
  unsettled.clear();
  clearAllDrafts();
}
export function beginSession(next: Session) {
  if (!next.csrf || !next.username || !next.expiresAt || (session && identity(session) !== identity(next))) {
    // The same person was given more access: the page opens again with it. Anything taken away ends the page.
    const more = Boolean(session && next.csrf && next.expiresAt && session.username === next.username && session.name === next.name &&
      Object.entries(session.permissions).every(([key, sites]) => sites.every((site) => next.permissions[key]?.includes(site))));
    clearSession();
    if (typeof window !== "undefined") window.dispatchEvent(new Event(more ? "workspace-changed" : "workspace-ended"));
    throw new Error("Access changed");
  }
  session = next;
  return next;
}
export async function validateSession() {
  return beginSession(await read<Session>("/api/auth/session", { background: true }));
}
function renewed(response: Response) {
  const token = response.headers?.get("x-csrf-token");
  if (session && token) session.csrf = token;
}
function protectedHeaders(method: string, background = false): Record<string, string> {
  if (!session) return {};
  return method === "POST" ? { "x-csrf-token": session.csrf } : background ? { "x-assetflow-background": "1" } : {};
}

/** Local, authenticated file responses. Never pass a session token to a caller-supplied origin. */
export async function labelSheet(query:string,body?:{ids:string[];start:number}){
  const controller=new AbortController();
  const epoch=generation;
  const method=body?"POST":"GET";
  if(session) pending.add(controller);
  try {
    const response=await fetch("/api/labels?"+query,{method,signal:controller.signal,credentials:"same-origin",redirect:"error",
      headers:{...protectedHeaders(method),...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
    if(epoch!==generation) throw new NetworkError(false);
    renewed(response);
    const bytes=await response.arrayBuffer();
    if(epoch!==generation) throw new NetworkError(false);
    return new Response(bytes,{status:response.status,headers:response.headers});
  } finally {pending.delete(controller);}
}

export type Issue = { path: string; message: string; row?: number };

/** The host answered, and the answer was "no". */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly refId: string | null,
    readonly issues: Issue[],
    /** For EARLIER_SAVE: the result of the earlier attempt that was saved, when the host could give it. */
    readonly saved?: unknown,
  ) {
    super(message);
  }
}

/** The host did not answer, so whether the change was saved is not known. `confirmedNotSaved` is kept for older callers and is always false: the host cannot prove a negative. */
export class NetworkError extends Error {
  constructor(readonly confirmedNotSaved: boolean) {
    super("AssetFlow did not answer.");
  }
}

/**
 * A refresh the page made by itself went unanswered. What is on screen is still what the host last said, so it stays,
 * with any open form or confirmation; the next check tries again. A refusal is different: that data must go.
 */
export const missedRefresh = (failure: unknown) => !(failure instanceof ApiError) || failure.status >= 500;

// ---- connection state: set only by real request outcomes, never guessed ------

export type Connection = { reachable: boolean; lastOkAt: number | null };
let connection: Connection = { reachable: true, lastOkAt: null };
const connectionListeners = new Set<(state: Connection) => void>();

function setReachable(reachable: boolean) {
  connection = { reachable, lastOkAt: reachable ? Date.now() : connection.lastOkAt };
  connectionListeners.forEach((listener) => listener(connection));
}
export function onConnection(listener: (state: Connection) => void) {
  connectionListeners.add(listener);
  return () => void connectionListeners.delete(listener);
}
export const getConnection = () => connection;

async function send(method: "GET" | "POST", url: string, body: unknown, timeoutMs: number, background = false): Promise<unknown> {
  const epoch = generation;
  const controller = new AbortController();
  if (session) pending.add(controller);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { ...protectedHeaders(method, background), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    pending.delete(controller);
    clearTimeout(timer);
    throw new NetworkError(false);
  }
  if (epoch === generation) renewed(response);
  let data: unknown = null;
  let readable = true;
  try {
    data = await response.json();
  } catch {
    readable = false;
  } finally {
    pending.delete(controller);
    clearTimeout(timer);
  }
  if (epoch !== generation) throw new NetworkError(false);
  // Headers said success but the answer could not be read: the outcome is unknown, not a success.
  if (response.ok && !readable) throw new NetworkError(false);
  if (!response.ok) {
    const info = (data ?? {}) as { error?: string; code?: string; refId?: string | null; issues?: Issue[] };
    if (session && info.code === "SIGNED_OUT" && typeof window !== "undefined") window.dispatchEvent(new Event("workspace-ended"));
    throw new ApiError(
      response.status,
      info.code ?? "UNKNOWN",
      info.error ?? "Something went wrong in AssetFlow. Your entries are kept. Try again.",
      info.refId ?? null,
      Array.isArray(info.issues) ? info.issues : [],
    );
  }
  if (session && url === "/api/auth/reauth") session.csrf = (data as { csrf: string }).csrf;
  return data;
}

/** A read. Its failure never affects whether a write may be attempted. */
export async function read<T>(url: string, options: { timeoutMs?: number; background?: boolean } = {}): Promise<T> {
  try {
    const data = (await send("GET", url, undefined, options.timeoutMs ?? 15_000, options.background)) as T;
    setReachable(true);
    return data;
  } catch (error) {
    if (error instanceof ApiError) setReachable(true);
    throw error;
  }
}

/** A plain POST that is not a record write (the Google link, revealing a licence key). */
export async function post<T>(url: string, body: unknown): Promise<T> {
  const data = (await send("POST", url, body, 20_000)) as T;
  setReachable(true);
  return data;
}

export const newRequestId = () => crypto.randomUUID();

/**
 * Sends a file to the host to keep. Keeping a file changes no record, so sending it twice does no harm;
 * the save that then names the file (attaching it, importing it) is an ordinary save with its own identity.
 */
export async function upload(file: File, purpose: "assessment" | "import" | "item" | "fault", labId?: string): Promise<{ id: string; name: string; mime: string; size: number }> {
  const form = new FormData();
  form.set("file", file);
  form.set("purpose", purpose);
  if (labId) form.set("lab", labId);
  let response: Response;
  const epoch = generation;
  const controller = new AbortController();
  if (session) pending.add(controller);
  try {
    response = await fetch("/api/files", { method: "POST", headers: protectedHeaders("POST"), signal: controller.signal, body: form, credentials: "same-origin" });
    if (epoch !== generation) throw new NetworkError(false);
    renewed(response);
  } catch {
    throw new ApiError(0, "NETWORK", "The file could not be sent: AssetFlow did not answer. Nothing was attached. Try again.", null, []);
  } finally { pending.delete(controller); }
  const body = (await response.json().catch(() => null)) as { file?: { id: string; name: string; mime: string; size: number }; error?: string; code?: string; issues?: { path: string; message: string }[] } | null;
  if (epoch !== generation) throw new NetworkError(false);
  if (!response.ok || !body?.file) throw new ApiError(response.status, body?.code ?? "UPLOAD", body?.issues?.[0]?.message ?? body?.error ?? "The file could not be kept. Nothing was attached.", null, body?.issues ?? []);
  return body.file;
}

/**
 * Saves whose outcome is not known yet, by request ID, exactly as they were sent.
 * While one is here, that request is the one that gets retried: whatever the person
 * has typed since is a different change and is never sent under the same ID.
 */
const unsettled = new Map<string, { action: string; payload: unknown; body: string }>();
export const hasUnsettledSave = (requestId: string) => unsettled.has(requestId);

/**
 * True only when the host answered and refused the change, so nothing was saved and a new attempt is a
 * new request. A network failure, a timeout, a server error or EARLIER_SAVE is not that.
 */
export const definitelyRejected = (failure: unknown): failure is ApiError => failure instanceof ApiError && failure.status < 500 && failure.code !== "EARLIER_SAVE";

const earlierSave = (saved?: unknown) =>
  new ApiError(
    409,
    "EARLIER_SAVE",
    "An earlier attempt at this save had already gone through, with what was entered then. Nothing more was saved just now. Check the saved record. If your later change is still needed, save again and it will be made as a separate change.",
    null,
    [],
    saved,
  );

/** After the host said a different request was saved under this ID: what that request produced, if it can be read. */
async function earlierResult(requestId: string): Promise<unknown> {
  if (session) return undefined;
  try {
    return ((await send("GET", `/api/mutations/${requestId}`, undefined, 8_000)) as { result: unknown }).result;
  } catch {
    return undefined;
  }
}

async function sendWrite<T>(action: string, requestId: string, payload: unknown): Promise<T> {
  try {
    const data = (await send("POST", "/api/mutate", { action, requestId, payload }, 20_000)) as T;
    setReachable(true);
    return data;
  } catch (error) {
    if (error instanceof ApiError) setReachable(true);
    throw error;
  }
}

/**
 * A write. Always sent, whatever any earlier read did.
 *
 * If the host does not answer, the outcome is unknown. The request ID is looked up, and if the host
 * has the result it is returned. If it has not, the outcome is STILL unknown: the save may be running
 * and commit a moment later. So the exact request is remembered, and the next call with the same
 * request ID settles that request first. Retrying can therefore never create a second record, and a
 * save is never reported as failed when it may have succeeded.
 */
export async function write<T>(
  action: string,
  payload: unknown,
  requestId: string,
  hooks: { onUncertain?: () => void } = {},
): Promise<T> {
  const epoch = generation;
  const body = JSON.stringify(payload);
  const held = unsettled.get(requestId);
  if (held && (held.action !== action || held.body !== body)) {
    // Something else was sent under this ID and nobody knows yet whether it was saved. Find out, by sending
    // exactly that again (the host applies a request ID once), before anything different is attempted.
    try {
      const saved = await sendWrite(held.action, requestId, held.payload);
      unsettled.delete(requestId);
      throw earlierSave(saved);
    } catch (error) {
      if (error instanceof ApiError && error.code === "EARLIER_SAVE") throw error;
      if (error instanceof ApiError && error.code === "MUTATION_CHANGED") {
        unsettled.delete(requestId);
        throw earlierSave(await earlierResult(requestId));
      }
      if (!definitelyRejected(error)) {
        if (!(error instanceof ApiError)) setReachable(false);
        throw error instanceof ApiError ? error : new NetworkError(false);
      }
      // The earlier request was refused outright, so nothing was saved under this ID. The new one can go.
      unsettled.delete(requestId);
    }
  }

  try {
    const data = await sendWrite<T>(action, requestId, payload);
    unsettled.delete(requestId);
    return data;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === "MUTATION_CHANGED") {
        // An earlier send of this request landed with different values. That is NOT this save succeeding.
        unsettled.delete(requestId);
        throw earlierSave(await earlierResult(requestId));
      }
      if (error.status >= 500) unsettled.set(requestId, { action, payload: structuredClone(payload), body });
      else unsettled.delete(requestId);
      throw error;
    }
  }

  if (epoch !== generation) throw new NetworkError(false);
  // No answer. Remember exactly what was sent, then ask the host whether it has it.
  unsettled.set(requestId, { action, payload: structuredClone(payload), body });
  hooks.onUncertain?.();
  if (session) {
    await validateSession();
    if (epoch !== generation) throw new NetworkError(false);
    const saved = await sendWrite<T>(action, requestId, JSON.parse(body));
    unsettled.delete(requestId);
    return saved;
  }
  let earlier: T | null;
  try {
    earlier = await lookup<T>(requestId);
  } catch {
    setReachable(false);
    throw new NetworkError(false);
  }
  // The host answered the lookup, so it is reachable, whatever the answer was.
  setReachable(true);
  if (earlier !== null) {
    unsettled.delete(requestId);
    return earlier;
  }
  // Not there yet is not the same as not saved: the request stays remembered.
  throw new NetworkError(false);
}

/** The stored result of a request ID, or null when the host does not have one (yet). */
async function lookup<T>(requestId: string): Promise<T | null> {
  // The request row is committed together with the change, so a save that is still running
  // looks exactly like one that never arrived. Ask a few times before giving up on an answer.
  for (let attempt = 0; ; attempt++) {
    try {
      const found = (await send("GET", `/api/mutations/${requestId}`, undefined, 8_000)) as { result: T };
      return found.result;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      if (attempt >= 3) return null;
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    }
  }
}