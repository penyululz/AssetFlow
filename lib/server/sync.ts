/**
 * Sync between a shared workspace and a device's offline copy of it. First part: tickets.
 *
 * Three calls, all carrying the protocol version and the server's sync generation:
 *  - bootstrap: everything the person may see, a page at a time, and the change cursor to pull from afterwards;
 *  - pull: what changed since a cursor, as whole current records, never as differences;
 *  - push: changes made offline, each with the request ID it was given on the device, acknowledged one by one.
 *
 * What a device is sent is decided by the same queries the screens use, so it can never hold more than the
 * person could open: a requester's copy has no internal note, no file of one and no event about one.
 *
 * Nothing is taken on trust from the device. A pushed change is an ordinary save: the same parser, the same
 * permission checks against what is true now, the same version checks. A request ID that was already applied
 * returns the first result, so an interrupted push is simply sent again.
 */
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import { AppError, validation } from "./errors";
import { executeMutation } from "./mutations";
import { listTickets, ticketDetail, ticketOptions, visibleTicketIds } from "./tickets";
import { visibleLabs } from "./access";

export const SYNC_PROTOCOL = 1;
const BOOTSTRAP_PAGE = 25;
const PULL_CHANGES = 200;
const PUSH_OPERATIONS = 50;
const HELD_IDS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Changes a device may make while offline and send later. Everything else needs a connection in a shared
 * workspace (assignment, priority and due date, status, linking work), because others act on it at once.
 */
export const SYNC_PUSH_ACTIONS = new Set(["ticket.create", "ticket.comment"]);

/**
 * The identity of this copy of the records as far as devices are concerned. It changes when the records are
 * put back from a backup: cursors from before then mean nothing, and every device starts again from bootstrap
 * (keeping its own pending changes).
 */
export async function syncGeneration(tx: Tx): Promise<string> {
  const found = rows<{ value: string }>(await tx.execute(sql`select value #>> '{}' as value from settings where key = 'syncGeneration'`))[0];
  if (found?.value) return found.value;
  await tx.execute(sql`insert into settings (key, value) values ('syncGeneration', ${JSON.stringify(randomUUID())}::jsonb) on conflict (key) do nothing`);
  return rows<{ value: string }>(await tx.execute(sql`select value #>> '{}' as value from settings where key = 'syncGeneration'`))[0]!.value;
}
/** After a restore: every device refreshes. */
export async function newSyncGeneration(tx: Tx): Promise<string> {
  const next = randomUUID();
  await tx.execute(sql`
    insert into settings (key, value) values ('syncGeneration', ${JSON.stringify(next)}::jsonb)
    on conflict (key) do update set value = excluded.value`);
  return next;
}

/** Access can change without a ticket changing. Such a change must also rebuild the device's cached notes and options. */
async function actorGeneration(tx: Tx, actor: Actor): Promise<string> {
  const generation = await syncGeneration(tx);
  const sites = (await visibleLabs(tx, actor)).map((lab) => lab.id).sort();
  const scope = createHash("sha256").update(JSON.stringify([actor.id, actor.role, sites])).digest("hex");
  return `${generation}:${scope}`;
}

const latestChange = async (tx: Tx) => Number(rows<{ c: string }>(await tx.execute(sql`select coalesce(max(id), 0) as c from changes`))[0]?.c ?? 0);

export type TicketSnapshot = Awaited<ReturnType<typeof ticketDetail>>;
export type Bootstrap = {
  protocol: number;
  generation: string;
  /** Pull from here once the last page has been read. Taken before the first page, so nothing in between is missed. */
  changeCursor: number;
  options: Awaited<ReturnType<typeof ticketOptions>> | null;
  tickets: TicketSnapshot[];
  /** Pass back to get the next page; null when this was the last. */
  next: string | null;
};

/**
 * Everything the person may see, a page at a time. The first call (no cursor) fixes the change cursor and
 * carries the lists a ticket form needs; later calls carry it along inside the page cursor.
 */
export async function syncBootstrap(db: Db, actor: Actor, cursor?: string): Promise<Bootstrap> {
  // Name the access used BEFORE reading snapshots: a concurrent revocation must not label old notes with the new scope.
  const generation = await actorGeneration(db, actor);
  const parsed = /^(\d+):(\d+)$/.exec(cursor ?? "");
  const changeCursor = parsed ? Number(parsed[1]) : await latestChange(db);
  const offset = parsed ? Number(parsed[2]) : 0;
  const page = await listTickets(db, actor, { view: "all", limit: BOOTSTRAP_PAGE, cursor: String(offset) });
  const tickets: TicketSnapshot[] = [];
  for (const ticket of page.tickets) tickets.push(await ticketDetail(db, actor, ticket.id));
  return {
    protocol: SYNC_PROTOCOL,
    generation,
    changeCursor,
    options: parsed ? null : await ticketOptions(db, actor),
    tickets,
    next: page.nextCursor ? `${changeCursor}:${page.nextCursor}` : null,
  };
}

export type Pull = {
  protocol: number;
  generation: string;
  /** True when the device's copy cannot be brought up to date from where it is: it starts again from bootstrap. */
  reset: boolean;
  cursor: number;
  /** Whole current records of what changed and is visible to the person. */
  tickets: TicketSnapshot[];
  /** Of the IDs the device said it holds, the ones the person may no longer open. The device drops them. */
  removed: string[];
  /** True when there are further changes to pull straight away. */
  more: boolean;
};

/**
 * What changed since `since`. Records the person cannot see are passed over without a word, so a device learns
 * nothing about them, not even that they exist. Access that was taken away is found the other way round: the
 * device says which tickets it holds and is told which of those it must drop.
 */
export async function syncPull(db: Db, actor: Actor, input: { since: number; generation: string; held?: string[] }): Promise<Pull> {
  const generation = await actorGeneration(db, actor);
  const latest = await latestChange(db);
  const since = Number.isSafeInteger(input.since) && input.since >= 0 ? input.since : -1;
  if (input.generation !== generation || since < 0 || since > latest) {
    return { protocol: SYNC_PROTOCOL, generation, reset: true, cursor: latest, tickets: [], removed: [], more: false };
  }
  const changed = rows<{ id: string; entityId: string }>(
    await db.execute(sql`select id, entity_id as "entityId" from changes where id > ${since} and entity = 'ticket' order by id limit ${PULL_CHANGES + 1}`),
  );
  const batch = changed.slice(0, PULL_CHANGES);
  const more = changed.length > PULL_CHANGES;
  const tickets: TicketSnapshot[] = [];
  for (const id of [...new Set(batch.map((row) => row.entityId))]) {
    if (!UUID.test(id)) continue;
    try {
      tickets.push(await ticketDetail(db, actor, id));
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 404) throw error; // not theirs: passed over
    }
  }
  const held = [...new Set((input.held ?? []).filter((id) => UUID.test(id)))].slice(0, HELD_IDS);
  const removed: string[] = [];
  if (held.length) {
    const visible = new Set(await visibleTicketIds(db, actor, held));
    for (const id of held) if (!visible.has(id)) removed.push(id);
  }
  return { protocol: SYNC_PROTOCOL, generation, reset: false, cursor: more ? Number(batch.at(-1)!.id) : latest, tickets, removed, more };
}

export type PushOperation = { requestId: string; action: string; payload: unknown; /** The ID the device gave a record it created offline. */ tempId?: string };
export type PushAck =
  | { requestId: string; status: "applied"; result: Record<string, unknown>; /** The record's real ID, for a creation that carried a temporary one. */ id?: string }
  | { requestId: string; status: "rejected" | "conflict"; code: string; message: string; issues: { path: string; message: string }[] }
  /** Not tried, or not known to have been applied: the device keeps it and sends it again. */
  | { requestId: string; status: "retry"; message: string };

/** Replaces every temporary ID inside a payload with the real one it was given. */
function resolve(value: unknown, ids: Map<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((entry) => resolve(entry, ids));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry, ids)]));
  return value;
}
const mentions = (value: unknown, ids: Set<string>): boolean =>
  typeof value === "string" ? ids.has(value) : Array.isArray(value) ? value.some((entry) => mentions(entry, ids)) : Boolean(value) && typeof value === "object" && Object.values(value as object).some((entry) => mentions(entry, ids));

/**
 * Applies changes made offline, in the order they were made, and answers for each one.
 *  - applied: saved now, or already saved by an earlier attempt with the same request ID (the result is the same);
 *  - rejected / conflict: the server refused it. The device keeps the person's entry for them to review; it is
 *    never dropped and never silently overwritten;
 *  - retry: an unexpected failure. This operation and those after it were not applied; the device sends them again.
 * A change that depends on a record whose creation was refused is refused with it.
 * `resolved` carries temporary IDs settled by earlier pushes, so a reply written offline to a ticket that was
 * also created offline finds its ticket even when the two travel in different pushes.
 */
export async function syncPush(db: Db, actor: Actor, input: { operations: unknown; resolved?: unknown }): Promise<{ protocol: number; generation: string; acks: PushAck[]; resolved: Record<string, string> }> {
  if (!Array.isArray(input.operations) || input.operations.length > PUSH_OPERATIONS) {
    throw validation([{ path: "operations", message: `Send up to ${PUSH_OPERATIONS} changes at a time.` }]);
  }
  const ids = new Map<string, string>();
  if (input.resolved && typeof input.resolved === "object") {
    for (const [temp, real] of Object.entries(input.resolved as Record<string, unknown>)) if (typeof real === "string" && UUID.test(real)) ids.set(temp, real);
  }
  const refused = new Set<string>();
  const acks: PushAck[] = [];
  let stopped: string | null = null;
  for (const raw of input.operations as Partial<PushOperation>[]) {
    const requestId = typeof raw?.requestId === "string" ? raw.requestId : "";
    const action = typeof raw?.action === "string" ? raw.action : "";
    if (stopped) {
      acks.push({ requestId, status: "retry", message: stopped });
      continue;
    }
    const refuse = (code: string, message: string) => {
      if (typeof raw?.tempId === "string") refused.add(raw.tempId);
      acks.push({ requestId, status: "rejected", code, message, issues: [] });
    };
    if (!SYNC_PUSH_ACTIONS.has(action)) {
      refuse("NEEDS_CONNECTION", "This change can only be made while connected to the team workspace.");
      continue;
    }
    if (mentions(raw.payload, refused)) {
      refuse("DEPENDENCY", "This belongs to something that could not be saved, so it was not saved either.");
      continue;
    }
    try {
      const result = await executeMutation(db, actor, { action, requestId, payload: resolve(raw.payload, ids) });
      const created = action === "ticket.create" ? (result as { ticket?: { id?: string } }).ticket?.id : undefined;
      if (created && typeof raw.tempId === "string") ids.set(raw.tempId, created);
      acks.push({ requestId, status: "applied", result, ...(created ? { id: created } : {}) });
    } catch (error) {
      if (error instanceof AppError && error.status >= 400 && error.status < 500) {
        if (typeof raw.tempId === "string") refused.add(raw.tempId);
        acks.push({ requestId, status: error.status === 409 ? "conflict" : "rejected", code: error.code, message: error.message, issues: error.issues });
        continue;
      }
      console.error("[sync] a pushed change failed unexpectedly", error);
      stopped = "The workspace could not save this just now. Nothing after it was sent on; it will be tried again.";
      acks.push({ requestId, status: "retry", message: stopped });
    }
  }
  return { protocol: SYNC_PROTOCOL, generation: await actorGeneration(db, actor), acks, resolved: Object.fromEntries(ids) };
}
