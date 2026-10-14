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
  if (!name) issues.push({ path: "name", message: "Enter the site name." });
  else if (name.length > 80) issues.push({ path: "name", message: "Use 80 characters or fewer." });
  if (location && location.length > 120) issues.push({ path: "location", message: "Use 120 characters or fewer." });
  if (issues.length) throw validation(issues);
  return { name, location };
}

export async function runLabCreate(tx: Tx, actor: Actor, input: LabCreateInput): Promise<{ lab: LabRef }> {
  requireAdministrator(actor, "create sites");
  // Lab numbers are drawn one at a time so codes (L1, L2, …) never collide.
  await tx.execute(sql`select pg_advisory_xact_lock(3002)`);
  const taken = rows<{ id: string }>(await tx.execute(sql`select id from labs where lower(name) = lower(${input.name})`))[0];
  if (taken) {
    throw conflict("DUPLICATE_LAB", `A site named ${input.name} already exists.`, [
      { path: "name", message: `A site named ${input.name} already exists.` },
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
  if (!/^\S+@\S+$/.test(login) || login.length > 120) issues.push({ path: "login", message: "Enter a login such as name@assets.local." });
  if (role !== "administrator" && role !== "technician" && role !== "approver" && role !== "requester") {
    issues.push({ path: "role", message: "Choose administrator, technician, approver or requester." });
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
  requireAdministrator(actor, "assign sites");
  const user = rows<{ id: string }>(await tx.execute(sql`select id from users where id = ${input.userId} for update`))[0];
  if (!user) throw notFound("That person no longer exists.");
  await tx.execute(sql`delete from lab_assignments where user_id = ${input.userId}`);
  try {
    for (const labId of input.labIds) {
      await tx.execute(sql`insert into lab_assignments (user_id, lab_id) values (${input.userId}, ${labId})`);
    }
  } catch (error) {
    if (pgCode(error).code === "23503") throw validation([{ path: "labIds", message: "One of those sites no longer exists." }]);
    throw error;
  }
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, detail)
    values (${actor.id}, 'assignment.set', 'user', ${input.userId}, ${JSON.stringify({ labIds: input.labIds })}::jsonb)`);
  return { userId: input.userId, labIds: input.labIds };
}

// ---- lab.update / lab.archive / lab.restore --------------------------------

export type LabUpdateInput = { id: string; expectedVersion: number; name: string; code: string; location: string | null; capacity: number | null };

export function parseLabUpdate(payload: unknown): LabUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const base = parseLabCreate(source);
  const code = typeof source.code === "string" ? source.code.trim().toUpperCase() : "";
  const capacity = source.capacity === null || source.capacity === undefined || source.capacity === "" ? null : Number(source.capacity);
  const issues: Issue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That site no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (!/^[A-Z0-9]{1,8}$/.test(code)) issues.push({ path: "code", message: "Use 1 to 8 letters or digits, for example L2 or PHY." });
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0 || capacity > 10_000)) {
    issues.push({ path: "capacity", message: "Enter the number of seats, or leave it blank." });
  }
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, name: base.name, code, location: base.location, capacity };
}

const labResult = async (tx: Tx, id: string) =>
  rows<LabRef & { location: string | null; capacity: number | null; version: number; archived: boolean }>(
    await tx.execute(sql`select id, code, name, location, capacity, version, archived_at is not null as archived from labs where id = ${id}`),
  )[0]!;

export async function runLabUpdate(tx: Tx, actor: Actor, input: LabUpdateInput) {
  requireAdministrator(actor, "edit sites");
  const current = rows<{ version: number }>(await tx.execute(sql`select version from labs where id = ${input.id} for update`))[0];
  if (!current) throw notFound("That site no longer exists.");
  if (current.version !== input.expectedVersion) {
    throw conflict("VERSION_CONFLICT", "Someone else changed this site. Review the latest version before saving again.");
  }
  for (const [path, column, value] of [
    ["name", sql`lower(name)`, input.name.toLowerCase()],
    ["code", sql`lower(code)`, input.code.toLowerCase()],
  ] as const) {
    const taken = rows(await tx.execute(sql`select 1 from labs where ${column} = ${value} and id <> ${input.id}`)).length > 0;
    if (taken) {
      const message = path === "name" ? `A site named ${input.name} already exists.` : `The code ${input.code} is used by another site.`;
      throw conflict("DUPLICATE_LAB", message, [{ path, message }]);
    }
  }
  await tx.execute(sql`
    update labs set name = ${input.name}, code = ${input.code}, location = ${input.location}, capacity = ${input.capacity} where id = ${input.id}`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'lab.update', 'lab', ${input.id}, ${input.id}, ${JSON.stringify({ code: input.code, name: input.name })}::jsonb)`);
  return { lab: await labResult(tx, input.id) };
}

export function parseId(payload: unknown): { id: string } {
  const id = (payload as { id?: unknown } | null)?.id;
  if (!isUuid(id)) throw validation([{ path: "id", message: "That record no longer exists." }]);
  return { id };
}

async function setLabArchived(tx: Tx, actor: Actor, id: string, archived: boolean) {
  requireAdministrator(actor, archived ? "archive sites" : "restore sites");
  const current = rows<{ archived: boolean }>(await tx.execute(sql`select archived_at is not null as archived from labs where id = ${id} for update`))[0];
  if (!current) throw notFound("That site no longer exists.");
  if (current.archived !== archived) {
    await tx.execute(sql`update labs set archived_at = ${archived ? sql`now()` : sql`null`} where id = ${id}`);
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id, lab_id)
      values (${actor.id}, ${archived ? "lab.archive" : "lab.restore"}, 'lab', ${id}, ${id})`);
  }
  return { lab: await labResult(tx, id) };
}
export const runLabArchive = (tx: Tx, actor: Actor, input: { id: string }) => setLabArchived(tx, actor, input.id, true);
export const runLabRestore = (tx: Tx, actor: Actor, input: { id: string }) => setLabArchived(tx, actor, input.id, false);

// ---- user.update / user.resetPassword --------------------------------------

export type UserUpdateInput = { id: string; expectedVersion: number; name: string; role: Role; active: boolean };

export function parseUserUpdate(payload: unknown): UserUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const name = tidyName(typeof source.name === "string" ? source.name : "");
  const issues: Issue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That person no longer exists." });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
  if (!name) issues.push({ path: "name", message: "Enter the person's name." });
  if (source.role !== "administrator" && source.role !== "technician" && source.role !== "approver" && source.role !== "requester") {
    issues.push({ path: "role", message: "Choose administrator, technician, approver or requester." });
  }
  if (typeof source.active !== "boolean") issues.push({ path: "active", message: "Choose active or deactivated." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, name, role: source.role as Role, active: source.active as boolean };
}

export async function runUserUpdate(tx: Tx, actor: Actor, input: UserUpdateInput) {
  requireAdministrator(actor, "edit staff accounts");
  // One at a time, so two administrators cannot each remove the other and leave none.
  await tx.execute(sql`select pg_advisory_xact_lock(3003)`);
  const current = rows<{ version: number; role: Role; active: boolean }>(
    await tx.execute(sql`select version, role, active from users where id = ${input.id} for update`),
  )[0];
  if (!current) throw notFound("That person no longer exists.");
  if (current.version !== input.expectedVersion) {
    throw conflict("VERSION_CONFLICT", "Someone else changed this account. Review the latest version before saving again.");
  }
  const wasAdmin = current.role === "administrator" && current.active;
  const staysAdmin = input.role === "administrator" && input.active;
  if (wasAdmin && !staysAdmin) {
    const others = rows(await tx.execute(sql`select 1 from users where role = 'administrator' and active and id <> ${input.id}`)).length;
    if (others === 0) {
      throw conflict("LAST_ADMINISTRATOR", "This is the only active administrator. Make someone else an administrator first.");
    }
  }
  await tx.execute(sql`update users set name = ${input.name}, role = ${input.role}, active = ${input.active} where id = ${input.id}`);
  if (!input.active) await tx.execute(sql`update sessions set revoked_at = now() where user_id = ${input.id} and revoked_at is null`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, detail)
    values (${actor.id}, 'user.update', 'user', ${input.id}, ${JSON.stringify({ role: input.role, active: input.active })}::jsonb)`);
  const user = rows<{ id: string; name: string; login: string; role: Role; active: boolean; version: number }>(
    await tx.execute(sql`select id, name, login, role, active, version from users where id = ${input.id}`),
  )[0]!;
  return { user };
}

export type PasswordResetInput = { id: string; temporaryPassword: string };

export function parsePasswordReset(payload: unknown): PasswordResetInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That person no longer exists." });
  const weak = passwordIssue(source.temporaryPassword, "temporaryPassword");
  if (weak) issues.push(weak);
  if (issues.length) throw validation(issues);
  return { id: source.id as string, temporaryPassword: source.temporaryPassword as string };
}

export async function runPasswordReset(tx: Tx, actor: Actor, input: PasswordResetInput) {
  requireAdministrator(actor, "reset passwords");
  const passwordHash = await hashPassword(input.temporaryPassword);
  const updated = await tx.execute(sql`update users set password_hash = ${passwordHash}, must_change_password = true where id = ${input.id} returning id`);
  if (updated.rows.length === 0) throw notFound("That person no longer exists.");
  await tx.execute(sql`update sessions set revoked_at = now() where user_id = ${input.id} and revoked_at is null`);
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id) values (${actor.id}, 'user.resetPassword', 'user', ${input.id})`);
  return { userId: input.id };
}
