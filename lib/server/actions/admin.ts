import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { requireAdministrator, type LabRef } from "../access";
import { hashPassword, passwordIssue, type Actor, type Role } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, pgCode, validation, type Issue } from "../errors";

const isUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// ---- lab.create -------------------------------------------------------------

export type LabCreateInput = { name: string; location: string | null };

export function parseLabCreate(payload: unknown): LabCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const name = tidyName(typeof source.name === "string" ? source.name : "");
  const location = tidyName(typeof source.location === "string" ? source.location : "") || null;
  const issues: Issue[] = [];
  if (!name) issues.push({ path: "name", message: "Enter the lab name." });
  else if (name.length > 80) issues.push({ path: "name", message: "Use 80 characters or fewer." });
  if (location && location.length > 120) issues.push({ path: "location", message: "Use 120 characters or fewer." });
  if (issues.length) throw validation(issues);
  return { name, location };
}

export async function runLabCreate(tx: Tx, actor: Actor, input: LabCreateInput): Promise<{ lab: LabRef }> {
  requireAdministrator(actor, "create labs");
  // Lab numbers are drawn one at a time so codes (L1, L2, …) never collide.
  await tx.execute(sql`select pg_advisory_xact_lock(3002)`);
  const taken = rows<{ id: string }>(await tx.execute(sql`select id from labs where lower(name) = lower(${input.name})`))[0];
  if (taken) {
    throw conflict("DUPLICATE_LAB", `A lab named ${input.name} already exists.`, [
      { path: "name", message: `A lab named ${input.name} already exists.` },
    ]);
  }
  let number = Number(rows<{ n: string }>(await tx.execute(sql`select coalesce(max(number), 0) + 1 as n from labs`))[0]!.n);
  while (rows(await tx.execute(sql`select 1 from labs where lower(code) = ${`l${number}`}`)).length) number++;
  const lab = rows<LabRef>(
    await tx.execute(sql`
      insert into labs (number, code, name, location) values (${number}, ${`L${number}`}, ${input.name}, ${input.location})
      returning id, code, name`),
  )[0]!;
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'lab.create', 'lab', ${lab.id}, ${lab.id}, ${JSON.stringify({ code: lab.code, name: lab.name })}::jsonb)`);
  return { lab };
}

// ---- user.create ------------------------------------------------------------

export type UserCreateInput = { name: string; login: string; role: Role; temporaryPassword: string };

export function parseUserCreate(payload: unknown): UserCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const name = tidyName(typeof source.name === "string" ? source.name : "");
  const login = typeof source.login === "string" ? source.login.trim() : "";
  const role = source.role;
  const issues: Issue[] = [];
  if (!name) issues.push({ path: "name", message: "Enter the person's name." });
  if (!/^\S+@\S+$/.test(login) || login.length > 120) issues.push({ path: "login", message: "Enter a login such as name@labreport.local." });
  if (role !== "administrator" && role !== "technician" && role !== "approver") {
    issues.push({ path: "role", message: "Choose administrator, technician or approver." });
  }
  const weak = passwordIssue(source.temporaryPassword, "temporaryPassword");
  if (weak) issues.push(weak);
  if (issues.length) throw validation(issues);
  return { name, login, role: role as Role, temporaryPassword: source.temporaryPassword as string };
}

export async function runUserCreate(tx: Tx, actor: Actor, input: UserCreateInput) {
  requireAdministrator(actor, "add staff accounts");
  const taken = rows(await tx.execute(sql`select 1 from users where lower(login) = lower(${input.login})`)).length > 0;
  if (taken) {
    throw conflict("DUPLICATE_LOGIN", `The login ${input.login} is already in use.`, [
      { path: "login", message: `The login ${input.login} is already in use.` },
    ]);
  }
  const passwordHash = await hashPassword(input.temporaryPassword);
  const user = rows<{ id: string; name: string; login: string; role: Role }>(
    await tx.execute(sql`
      insert into users (name, login, password_hash, role, must_change_password)
      values (${input.name}, ${input.login}, ${passwordHash}, ${input.role}, true)
      returning id, name, login, role`),
  )[0]!;
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, detail)
    values (${actor.id}, 'user.create', 'user', ${user.id}, ${JSON.stringify({ login: user.login, role: user.role })}::jsonb)`);
  return { user };
}

// ---- assignment.set ---------------------------------------------------------

export type AssignmentSetInput = { userId: string; labIds: string[] };

export function parseAssignmentSet(payload: unknown): AssignmentSetInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.userId)) issues.push({ path: "userId", message: "Choose a person." });
  if (!Array.isArray(source.labIds) || !source.labIds.every(isUuid)) issues.push({ path: "labIds", message: "Choose labs from the list." });
  if (issues.length) throw validation(issues);
  return { userId: source.userId as string, labIds: [...new Set(source.labIds as string[])].sort() };
}

export async function runAssignmentSet(tx: Tx, actor: Actor, input: AssignmentSetInput) {
  requireAdministrator(actor, "assign labs");
  const user = rows<{ id: string }>(await tx.execute(sql`select id from users where id = ${input.userId} for update`))[0];
  if (!user) throw notFound("That person no longer exists.");
  await tx.execute(sql`delete from lab_assignments where user_id = ${input.userId}`);
  try {
    for (const labId of input.labIds) {
      await tx.execute(sql`insert into lab_assignments (user_id, lab_id) values (${input.userId}, ${labId})`);
    }
  } catch (error) {
    if (pgCode(error).code === "23503") throw validation([{ path: "labIds", message: "One of those labs no longer exists." }]);
    throw error;
  }
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, detail)
    values (${actor.id}, 'assignment.set', 'user', ${input.userId}, ${JSON.stringify({ labIds: input.labIds })}::jsonb)`);
  return { userId: input.userId, labIds: input.labIds };
}
