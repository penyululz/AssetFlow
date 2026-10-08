import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound, validation, type Issue } from "./errors";

export type SavedView = { id: string; name: string; query: string; hiddenColumns: string[] };
const SCREENS = ["inventory"];

/** The signed-in person's own saved views of a screen, by name. Views are private to the person who saved them. */
export async function listViews(tx: Tx, actor: Actor, screen: string): Promise<SavedView[]> {
  return rows<SavedView>(await tx.execute(sql`select id, name, query, hidden_columns as "hiddenColumns" from saved_views where user_id = ${actor.id} and screen = ${screen} order by lower(name)`));
}

export type ViewInput = { screen: string; name: string; query: string; hiddenColumns: string[] };
export function parseViewSave(payload: unknown): ViewInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const name = typeof source.name === "string" ? tidyName(source.name).slice(0, 60) : "";
  if (typeof source.screen !== "string" || !SCREENS.includes(source.screen)) issues.push({ path: "screen", message: "Views cannot be saved for that screen." });
  if (!name) issues.push({ path: "name", message: "Name the view." });
  if (typeof source.query !== "string" || source.query.length > 2000) issues.push({ path: "query", message: "These filters are too long to save." });
  const hidden = Array.isArray(source.hiddenColumns) ? source.hiddenColumns.filter((entry): entry is string => typeof entry === "string" && /^[a-z]{1,20}$/.test(entry)).slice(0, 20) : [];
  if (issues.length) throw validation(issues);
  return { screen: source.screen as string, name, query: source.query as string, hiddenColumns: hidden };
}

/** Saves the view under its name; saving again under the same name replaces it. */
export async function runViewSave(tx: Tx, actor: Actor, input: ViewInput) {
  await tx.execute(sql`
    insert into saved_views (user_id, screen, name, query, hidden_columns) values (${actor.id}, ${input.screen}, ${input.name}, ${input.query}, ${JSON.stringify(input.hiddenColumns)}::jsonb)
    on conflict (user_id, screen, lower(name)) do update set name = excluded.name, query = excluded.query, hidden_columns = excluded.hidden_columns, updated_at = now()`);
  return { views: await listViews(tx, actor, input.screen) };
}

export function parseViewDelete(payload: unknown): { id: string } {
  const id = (payload as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw validation([{ path: "id", message: "That view no longer exists." }]);
  return { id };
}
export async function runViewDelete(tx: Tx, actor: Actor, input: { id: string }) {
  const gone = rows<{ screen: string }>(await tx.execute(sql`delete from saved_views where id = ${input.id} and user_id = ${actor.id} returning screen`))[0];
  if (!gone) throw notFound("That view no longer exists.");
  return { views: await listViews(tx, actor, gone.screen) };
}