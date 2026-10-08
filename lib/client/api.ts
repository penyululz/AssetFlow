"use client";

export type Issue = { path: string; message: string; row?: number };

/** The host answered, and the answer was "no". */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly refId: string | null,
    readonly issues: Issue[],
  ) {
    super(message);
  }
}

/** The host did not answer. `saved` is false only when the host confirmed nothing was saved. */
export class NetworkError extends Error {
  constructor(readonly confirmedNotSaved: boolean) {
    super("Can't reach the LabReport host.");
  }
}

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

// ---- session gate: the shell opens the sign-in dialog and resolves when done --

let sessionGate: (() => Promise<void>) | null = null;
export function setSessionGate(gate: (() => Promise<void>) | null) {
  sessionGate = gate;
}
async function waitForSignIn(error: ApiError) {
  if (!sessionGate) throw error;
  await sessionGate();
}

async function send(method: "GET" | "POST", url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new NetworkError(false);
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const info = (data ?? {}) as { error?: string; code?: string; refId?: string | null; issues?: Issue[] };
    throw new ApiError(
      response.status,
      info.code ?? "UNKNOWN",
      info.error ?? "Something went wrong on the LabReport host. Your entries are kept. Try again.",
      info.refId ?? null,
      Array.isArray(info.issues) ? info.issues : [],
    );
  }
  return data;
}

const isSessionExpiry = (error: unknown): error is ApiError => error instanceof ApiError && error.status === 401 && error.code === "SESSION";

/** A read. Its failure never affects whether a write may be attempted. */
export async function read<T>(url: string, options: { timeoutMs?: number; background?: boolean } = {}): Promise<T> {
  for (;;) {
    try {
      const data = (await send("GET", url, undefined, options.timeoutMs ?? 15_000)) as T;
      setReachable(true);
      return data;
    } catch (error) {
      if (isSessionExpiry(error)) {
        await waitForSignIn(error);
        continue;
      }
      if (error instanceof ApiError) setReachable(true);
      throw error;
    }
  }
}

/** A plain POST that is not a record write (sign-in, sign-out, password change). */
export async function post<T>(url: string, body: unknown): Promise<T> {
  const data = (await send("POST", url, body, 20_000)) as T;
  setReachable(true);
  return data;
}

export const newRequestId = () => crypto.randomUUID();

/**
 * A write. Always sent, whatever any earlier read did.
 *
 * If the host does not answer, the outcome is unknown, so the request ID is
 * looked up before anything is reported: the caller either gets the saved
 * result or a NetworkError saying whether "not saved" was confirmed. Retrying
 * with the same request ID can never create a second record.
 */
export async function write<T>(
  action: string,
  payload: unknown,
  requestId: string,
  hooks: { onUncertain?: () => void } = {},
): Promise<T> {
  for (;;) {
    try {
      const data = (await send("POST", "/api/mutate", { action, requestId, payload }, 20_000)) as T;
      setReachable(true);
      return data;
    } catch (error) {
      if (isSessionExpiry(error)) {
        await waitForSignIn(error);
        continue;
      }
      if (error instanceof ApiError) {
        setReachable(true);
        if (error.code === "MUTATION_CHANGED") {
          // An earlier send of this request did land. Show what was really saved.
          const earlier = await lookup<T>(requestId).catch(() => null);
          if (earlier) return earlier;
        }
        throw error;
      }
      hooks.onUncertain?.();
      try {
        const earlier = await lookup<T>(requestId);
        setReachable(true);
        if (earlier) return earlier;
        throw new NetworkError(true);
      } catch (lookupError) {
        if (isSessionExpiry(lookupError)) {
          await waitForSignIn(lookupError);
          continue;
        }
        if (lookupError instanceof NetworkError && lookupError.confirmedNotSaved) throw lookupError;
        setReachable(false);
        throw new NetworkError(false);
      }
    }
  }
}

/** The stored result of a request ID, or null when the host says nothing was saved. */
async function lookup<T>(requestId: string): Promise<T | null> {
  try {
    const found = (await send("GET", `/api/mutations/${requestId}`, undefined, 8_000)) as { result: T };
    return found.result;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}
