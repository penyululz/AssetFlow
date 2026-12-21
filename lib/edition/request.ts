/**
 * Who is asking. This is the Community side: AssetFlow is open to this computer only, and whoever uses it is the local
 * operator. An edition with accounts replaces this file.
 */
import type { NextResponse } from "next/server";
import type { Db } from "@/lib/server/db";
import type { AppError } from "@/lib/server/errors";
import { checkLocalHost, checkLocalOrigin, HERE, type Where } from "@/lib/server/local-gate";
import { localWorkspaceActor } from "@/lib/server/local-workspace";
import { localPrincipal, type Principal } from "@/lib/server/principal";
import { loadTimeZone } from "@/lib/server/settings";

export type Resolved = { principal: Principal; renewed: { cookie: string; csrf: string } | null };
export type Gate = {
  /** The way in, before any database read. Throws when the address is not one AssetFlow answers. */
  where(head: Headers, path: string | null): Where;
  /** A write must come from the AssetFlow page itself. */
  origin(request: Request, head: Headers, where: Where): void;
  /** Who is asking. Null only when nobody is and `required` is false. */
  resolve(db: Db, head: Headers, where: Where, required: boolean, request: Request | null): Promise<Resolved | null>;
  csrf(head: Headers, principal: Principal, renewed: Resolved["renewed"]): string | null;
  renew(response: NextResponse, renewed: Resolved["renewed"]): void;
  refused(response: NextResponse, error: AppError, head: Headers): void;
  /** Whether the readiness check must answer without opening the workspace. */
  readyWithoutOpening(db: Db): Promise<boolean>;
};

export const gate: Gate = {
  where(head) {
    checkLocalHost(head);
    return HERE;
  },
  origin: (request, head) => checkLocalOrigin(request, head),
  async resolve(db) {
    await loadTimeZone(db);
    return { principal: localPrincipal(await localWorkspaceActor(db)), renewed: null };
  },
  csrf: () => null,
  renew: () => undefined,
  refused: () => undefined,
  readyWithoutOpening: async () => false,
};

/** Page requests, before a page is chosen. A response here is sent instead of the page. */
export async function pageGate(head: Headers, _path: string): Promise<Response | null> {
  try {
    checkLocalHost(head);
  } catch {
    return new Response("Open AssetFlow on this computer.", { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return null;
}
