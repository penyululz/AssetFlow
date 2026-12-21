import { sql } from "drizzle-orm";
import { can, labsFor } from "@/lib/domain/permissions";
import { rows, type Db, type Tx } from "../db";
import { forbidden } from "../errors";
import { notSelf, requirePermission, type Principal } from "../principal";

function unavailable(): never { throw forbidden("Inspection unavailable.", "NOT_ALLOWED"); }

/** The site of a week's inspection, locked as the handlers that follow lock it, so a decision and a change take turns. */
export async function inspectionSite(tx: Tx, { inspectionId }: { inspectionId: string }) {
  const found = rows<{ lab: string }>(await tx.execute(sql`select lab_id as lab from inspections where id=${inspectionId} for update`))[0];
  return found?.lab ?? unavailable();
}

/**
 * The site a new week is opened at. Whether it exists and is in use is left to inspection.open, so the standalone
 * operator keeps its message; an account is refused by its grants before that for a site it does not hold.
 */
export async function openSite(_tx: Tx, input: { labId: string }) {
  return input.labId;
}

/** Results name the site's equipment, so recording them also needs to see that site's assets. */
export async function checkInspector(tx: Tx, p: Principal, input: { inspectionId?: string; labId?: string }) {
  if (p.kind === "local") return;
  const lab = input.inspectionId ? await inspectionSite(tx, { inspectionId: input.inspectionId }) : input.labId!;
  requirePermission(p, "inventory.view", lab);
}

/**
 * A hosted week is decided by someone other than the person who submitted it, whatever roles they hold.
 * The standalone operator has no second person and keeps deciding their own weeks.
 */
export async function checkIndependentReview(tx: Tx, p: Principal, input: { inspectionId: string }) {
  const found = rows<{ by: string | null }>(await tx.execute(sql`select submitted_by as by from inspections where id=${input.inspectionId} for update`))[0];
  if (!found) unavailable();
  notSelf(p, found.by, "review this week");
}

/**
 * Who may read a week at a site in a hosted workspace: its inspectors, and its reviewers unless `perform` asks for
 * the inspector's own screen. Either way the week lists the site's assets, so seeing those is needed too.
 * A missing or unknown site is refused the same way as another site.
 */
export function requireWeekReader(p: Principal, lab: string | null | undefined, perform = false) {
  if (p.kind !== "account") return;
  if (!lab) unavailable();
  if (!can(p.grants, "inspections.perform", lab) && (perform || !(can(p.grants, "inspections.review", lab) || can(p.grants,"reports.view",lab)))) unavailable();
  requirePermission(p, "inventory.view", lab);
}

/** The sites whose weeks a hosted person may list: as a reviewer only, or as either an inspector or a reviewer. */
export function weekSites(p: Principal, reviewing: boolean): string[] | "all" {
  if (p.kind !== "account") return "all";
  const view = labsFor(p.grants, "inventory.view");
  const keep = (list: "all" | string[]) => (list === "all" ? view : view === "all" ? list : list.filter((lab) => view.includes(lab)));
  if (reviewing) return keep(labsFor(p.grants, "inspections.review"));
  const either = [labsFor(p.grants,"reports.view"), labsFor(p.grants, "inspections.review"), labsFor(p.grants, "inspections.perform")];
  return keep(either.includes("all") ? "all" : [...new Set(either.flat() as string[])]);
}

/** The site of a week's inspection, for a read. */
export async function inspectionLab(db: Db | Tx, inspectionId: string) {
  return rows<{ lab: string }>(await db.execute(sql`select lab_id as lab from inspections where id=${inspectionId}`))[0]?.lab ?? null;
}
