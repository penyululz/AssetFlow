import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import type { Actor } from "../auth";
import type { LabRef } from "../sites/labs";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { runPlaceCreate } from "../sites/places";
import { isUuid } from "../query-helpers";

// ---- lab.create -------------------------------------------------------------

export type LabCreateInput = { name: string; location: string | null; code?: string; firstRoom?: string };

export function parseLabCreate(payload: unknown): LabCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const name = tidyName(typeof source.name === "string" ? source.name : "");
  const location = tidyName(typeof source.location === "string" ? source.location : "") || null;
  const code = typeof source.code === "string" ? source.code.trim().toUpperCase() : "";
  const firstRoom = typeof source.firstRoom === "string" ? tidyName(source.firstRoom) : "";
  const issues: Issue[] = [];
  if ((source.code != null && typeof source.code !== "string") || (code && !/^[A-Z0-9]{1,8}$/.test(code)))
    issues.push({ path: "code", message: "Use 1 to 8 letters or digits, for example L2 or PHY." });
  if ((source.firstRoom != null && typeof source.firstRoom !== "string") || firstRoom.length > 80)
    issues.push({ path: "firstRoom", message: "Enter a room name of 80 characters or fewer." });
  if (!name) issues.push({ path: "name", message: "Enter the site name." });
  else if (name.length > 80) issues.push({ path: "name", message: "Use 80 characters or fewer." });
  if (location && location.length > 120) issues.push({ path: "location", message: "Use 120 characters or fewer." });
  if (issues.length) throw validation(issues);
  return { name, location, ...(code && { code }), ...(firstRoom && { firstRoom }) };
}

export async function runLabCreate(tx: Tx, actor: Actor, input: LabCreateInput): Promise<{ lab: LabRef }> {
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
  const code = input.code ?? `L${number}`;
  if (input.code && rows(await tx.execute(sql`select 1 from labs where lower(code) = ${code.toLowerCase()}`)).length) {
    const message = `The code ${code} is used by another site.`;
    throw conflict("DUPLICATE_LAB", message, [{ path: "code", message }]);
  }
  const lab = rows<LabRef>(
    await tx.execute(sql`
      insert into labs (number, code, name, location) values (${number}, ${code}, ${input.name}, ${input.location})
      returning id, code, name`),
  )[0]!;
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'lab.create', 'lab', ${lab.id}, ${lab.id}, ${JSON.stringify({ code: lab.code, name: lab.name })}::jsonb)`);
  if (input.firstRoom) {
    // Both actions require sites.manage. Keep the room, site and audit entries in one transaction.
    await runPlaceCreate(tx, actor, { labId: lab.id, name: input.firstRoom, typeId: null, parentId: null });
  }
  return { lab };
}

// ---- lab.update / lab.archive / lab.restore --------------------------------

export type LabUpdateInput = { id: string; expectedVersion: number; name: string; code: string; location: string | null; capacity: number | null };

export function parseLabUpdate(payload: unknown): LabUpdateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const base = parseLabCreate({ name: source.name, location: source.location });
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
