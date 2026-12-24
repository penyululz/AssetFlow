import { sql, type SQL } from "drizzle-orm";

/**
 * Small helpers that many server files need in exactly the same form. They used to be copied into each
 * file; one copy here means a fix to one of them reaches every caller.
 */

/** A record id as PostgreSQL writes it. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/**
 * A timestamp column as the ISO text the screens expect (UTC, milliseconds, "Z"). A plain string is a column
 * name written in the code, never user input.
 */
export const iso = (column: string | SQL) =>
  typeof column === "string"
    ? sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`)
    : sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** A bracketed list of ids for `in (...)`; anything that is not an id is left out. */
export const uuids = (ids: string[]) => sql`(${sql.join(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => sql`${id}::uuid`), sql`, `)})`;

/** The path of a place from the outermost one inwards ("Block A › Room 2"), or null when there is none. */
export const placePath = (id: SQL) => sql`(
  with recursive up as (
    select id, name, parent_id, 1 as depth from places where id = ${id}
    union all select p.id, p.name, p.parent_id, up.depth + 1 from places p join up on p.id = up.parent_id where up.depth < 32)
  select string_agg(up.name, ' › ' order by up.depth desc) from up)`;

/** Text to look for anywhere in a value. % and _ are letters like any other here, not wildcards. */
export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
