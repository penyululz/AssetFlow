import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { forbidden } from "./errors";

export type LabRef = { id: string; code: string; name: string };

/** Active administrators' names, for "ask X" messages. */
export async function administratorNames(tx: Tx): Promise<string[]> {
  const found = rows<{ name: string }>(
    await tx.execute(sql`select name from users where role = 'administrator' and active order by name`),
  );
  return found.map((row) => row.name);
}

export function nameList(names: string[]): string {
  if (names.length === 0) return "An administrator";
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/**
 * Who sees every site. Said by naming the roles that do, never by "everyone who is not a technician":
 * a role added later sees nothing until it is listed here.
 */
export const seesAllSites = (actor: Pick<Actor, "role">) => actor.role === "administrator" || actor.role === "approver";
/** Staff who handle tickets. Approvers use ticketing as requesters. */
export const isSupport = (actor: Pick<Actor, "role">) => actor.role === "administrator" || actor.role === "technician";
/** An account for submitting and following tickets only: no inventory, stock, reports or settings. */
export const isRequester = (actor: Pick<Actor, "role">) => actor.role === "requester";

/**
 * Labs the user may see: every active lab for administrators and approvers, assigned labs for technicians.
 * For a requester the assigned labs are the sites they may report against, and nothing more is read from them.
 */
export async function visibleLabs(tx: Tx, actor: Actor): Promise<LabRef[]> {
  const scope = seesAllSites(actor) ? sql`` : sql`and l.id in (select lab_id from lab_assignments where user_id = ${actor.id})`;
  return rows<LabRef>(
    await tx.execute(sql`select l.id, l.code, l.name from labs l where l.archived_at is null ${scope} order by l.number`),
  );
}

/** Throws unless the user may add or change inventory in this lab. */
export async function requireLabWrite(tx: Tx, actor: Actor, labId: string): Promise<void> {
  if (actor.role === "administrator") return;
  const admins = nameList(await administratorNames(tx));
  if (actor.role === "approver") {
    throw forbidden(`Inventory is read-only for your role. ${admins} can add items.`);
  }
  // Only a technician reaches the assignment check below. Any other role is refused here by name.
  if (actor.role !== "technician") throw forbidden(`Your account is for tickets. ${admins} can change what it may do.`, "REQUESTER");
  const assigned = rows<{ lab_id: string }>(
    await tx.execute(sql`select lab_id from lab_assignments where user_id = ${actor.id}`),
  ).map((row) => row.lab_id);
  if (assigned.length === 0) throw forbidden(`You have no site assigned. ${admins} can assign you.`, "NOT_ASSIGNED");
  if (!assigned.includes(labId)) {
    const lab = rows<{ name: string }>(await tx.execute(sql`select name from labs where id = ${labId}`))[0];
    throw forbidden(`You are not assigned to ${lab?.name ?? "that site"}. Ask ${admins}.`, "NOT_ASSIGNED");
  }
}

export function requireAdministrator(actor: Actor, what: string): void {
  if (actor.role !== "administrator") throw forbidden(`Only an administrator can ${what}.`);
}
