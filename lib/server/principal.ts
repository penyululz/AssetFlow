/**
 * Who is asking, and what they may do (3.4 Stage 2, spec 5.2 and 5.5). In standalone this is always the local operator,
 * who holds every permission except running other people's accounts. In a hosted workspace it is the account behind a
 * live session, with the grants it holds right now.
 */
import { ALL_PERMISSIONS, can, labsFor, PERMISSION_SCOPE, STANDALONE_EXCLUDED, type Grant, type Permission } from "@/lib/domain/permissions";
import type { Actor } from "./auth";
import { AppError, forbidden } from "./errors";

export type Ingress = "local" | "loopback" | "lan" | "public";
export type Principal = {
  /** local: the standalone operator. account: a signed-in person. scheduled: the hosted scheduler, nobody's session. */
  kind: "local" | "account" | "scheduled";
  actor: Actor;
  accountId: string | null;
  sessionId: string | null;
  grants: Grant[];
  ingress: Ingress;
};

const LOCAL_GRANTS: Grant[] = [{ roleKey: "standalone", permissions: ALL_PERMISSIONS.filter((p) => !STANDALONE_EXCLUDED.includes(p)), labId: null }];

/** The standalone operator. */
export const localPrincipal = (actor: Actor): Principal => ({ kind: "local", actor, accountId: null, sessionId: null, grants: LOCAL_GRANTS, ingress: "local" });

/**
 * Scheduled work in a hosted workspace (the maintenance scheduler). It acts as its own users row, which no account can
 * use, holds only what the scheduler does, and is never the principal of a request.
 */
export const scheduledPrincipal = (actor: Actor): Principal => ({
  kind: "scheduled",
  actor,
  accountId: null,
  sessionId: null,
  grants: [{ roleKey: "scheduled", permissions: ["repairs.work"], labId: null }],
  ingress: "local",
});

const notAllowed = () => forbidden("You do not have access to this.", "NOT_ALLOWED");

/** Refuses unless `permission` is held at `labId` (or, for a workspace permission, at all). */
export function requirePermission(principal: Principal, permission: Permission, labId: string | null): void {
  if (!can(principal.grants, permission, PERMISSION_SCOPE[permission] === "site" ? labId : null)) throw notAllowed();
}

/** Refuses unless `permission` is held somewhere: the route-level check. Site filtering is the handler's. */
export function requireAnywhere(principal: Principal, permission: Permission): void {
  const where = labsFor(principal.grants, permission);
  if (where !== "all" && where.length === 0) throw notAllowed();
}

/** The sites where `permission` is held, for filtering lists. */
export const labsWhere = (principal: Principal, permission: Permission) => labsFor(principal.grants, permission);

/** Refuses a person approving, reviewing or confirming their own work. The standalone operator has no second person. */
export function notSelf(principal: Principal, authorUserId: string | null, what: string): void {
  if (principal.kind === "local") return;
  if (authorUserId !== null && authorUserId === principal.actor.id) throw new AppError(403, "NOT_SELF", `Someone else must ${what}.`);
}
