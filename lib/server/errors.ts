import { randomBytes } from "node:crypto";

export type Issue = { path: string; message: string; row?: number };

export type ErrorBody = { error: string; code: string; refId: string | null; issues: Issue[] };

/** An error the user can understand and act on. Anything else is treated as a server fault. */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 423 | 503,
    readonly code: string,
    message: string,
    readonly issues: Issue[] = [],
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const validation = (issues: Issue[]) =>
  new AppError(400, "VALIDATION", issues.length === 1 ? issues[0]!.message : "Some details need attention.", issues);
export const forbidden = (message: string, code = "FORBIDDEN") => new AppError(403, code, message);
/** No live session. Says nothing about why: unknown, ended, expired or suspended all look the same. */
/** The same answer for everything that is not offered on the internet address. */
export const privateOnly = () => forbidden("Connect on the workplace network to do this.", "PRIVATE_ONLY");
export const signedOut = () => new AppError(401, "SIGNED_OUT", "Sign in to continue.");
export const notFound = (message: string) => new AppError(404, "NOT_FOUND", message);
export const conflict = (code: string, message: string, issues: Issue[] = []) => new AppError(409, code, message, issues);

export const INTERNAL_MESSAGE = "Something went wrong in AssetFlow. Your entries are kept. Try again.";

/**
 * Maps any thrown value to an HTTP status and a safe body. Unexpected errors are
 * logged in full on the server under a reference ID; the user sees only the ID.
 */
export function errorResponse(error: unknown): { status: number; body: ErrorBody } {
  if (error instanceof AppError) {
    return { status: error.status, body: { error: error.message, code: error.code, refId: null, issues: error.issues } };
  }
  const refId = `ERR-${randomBytes(3).toString("hex").toUpperCase()}`;
  // First line: reference ID, what failed and the underlying cause, so one log search finds it. Stack follows.
  const oneLine = (text: string) => text.replace(/\s+/g, " ").slice(0, 400);
  const message = error instanceof Error ? oneLine(error.message) : oneLine(String(error));
  const cause = error instanceof Error && error.cause instanceof Error ? ` | cause: ${oneLine(error.cause.message)}` : "";
  const stack = error instanceof Error && error.stack ? `\n${error.stack}` : "";
  console.error(`[${new Date().toISOString()}] ${refId} ${message}${cause}${stack}`);
  return { status: 500, body: { error: INTERNAL_MESSAGE, code: "INTERNAL", refId, issues: [] } };
}

/** PostgreSQL error code of a thrown driver error, looking through Drizzle's wrapper. */
export function pgCode(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof candidate.code === "string" && /^[0-9A-Z]{5}$/.test(candidate.code)) {
      return { code: candidate.code, constraint: typeof candidate.constraint === "string" ? candidate.constraint : undefined };
    }
    current = candidate.cause;
  }
  return {};
}
