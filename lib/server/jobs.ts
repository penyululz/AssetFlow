/**
 * Background work: things that take too long to do while a page waits (an import, a large export).
 *
 * A job is a row. It is asked for through the ordinary save endpoint (so asking twice starts one job),
 * then carried out by this process away from any request. Everything about how far it has got is in the
 * row, so:
 *  - progress can be shown from any device;
 *  - it can be cancelled: the worker looks at the row between steps and stops cleanly;
 *  - if the host stops half way, the job is picked up again and carries on from the step it had reached.
 * Each kind of job says how it is authorised when asked for, and how one run of it works.
 */
import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "./auth";
import { getDb, rows, type Db, type Tx } from "./db";
import { AppError, conflict, forbidden, notFound, validation } from "./errors";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type Job = {
  id: string;
  kind: string;
  /** What the job is, in words, for the list. */
  title: string;
  status: JobStatus;
  done: number;
  total: number | null;
  message: string | null;
  result: unknown;
  error: string | null;
  file: { id: string; name: string } | null;
  cancelRequested: boolean;
  createdBy: string;
  mine: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

/** Thrown inside a job when the person has asked for it to stop. */
export class Cancelled extends Error {}

export type JobRun<P, S> = {
  db: Db;
  id: string;
  actor: Actor;
  payload: P;
  /** What the job saved about its own progress the last time it ran (null on a first run). */
  state: S | null;
  done: number;
  /**
   * Records how far the job has got and what it needs to carry on from here. Call it after each step that
   * has been saved. Throws `Cancelled` if the job has been asked to stop, so the next step is never started.
   */
  progress(update: { done: number; total?: number | null; message?: string; state?: S }): Promise<void>;
};
export type JobKind<P = unknown, S = unknown> = {
  title(payload: P): string;
  /** Checks the request and the person's right to make it, and returns the payload to keep. Runs in the asking transaction. */
  accept(tx: Tx, actor: Actor, payload: unknown): Promise<{ payload: P; labId?: string | null }>;
  /** Does the work, or carries on with it. Returns what to show when finished. */
  run(job: JobRun<P, S>): Promise<{ result?: unknown; fileId?: string | null; message?: string }>;
};

const kinds = new Map<string, JobKind<never, never>>();
export function registerJob<P, S>(kind: string, definition: JobKind<P, S>) {
  kinds.set(kind, definition as unknown as JobKind<never, never>);
}
const kindOf = (kind: string) => kinds.get(kind) as unknown as JobKind | undefined;

const STALE = sql`interval '90 seconds'`;
const iso = (column: ReturnType<typeof sql>) => sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

type Row = Omit<Job, "title" | "file" | "mine"> & { payload: unknown; fileId: string | null; fileName: string | null; ownerId: string };
const select = sql`
  select j.id, j.kind, j.status, j.done, j.total, j.message, j.result, j.error, j.payload, j.cancel_requested as "cancelRequested",
    j.file_id as "fileId", f.name as "fileName", u.name as "createdBy", j.created_by as "ownerId",
    ${iso(sql`j.created_at`)} as "createdAt", ${iso(sql`j.started_at`)} as "startedAt", ${iso(sql`j.finished_at`)} as "finishedAt"
  from jobs j join users u on u.id = j.created_by left join files f on f.id = j.file_id`;
const view = (row: Row, actor: Actor): Job => {
  const { payload, fileId, fileName, ownerId, ...rest } = row;
  return { ...rest, title: kindOf(row.kind)?.title(payload) ?? row.kind, file: fileId ? { id: fileId, name: fileName ?? "file" } : null, mine: ownerId === actor.id };
};

/** A person sees the jobs they asked for; an administrator sees everyone's. */
export async function listJobs(tx: Tx, actor: Actor, options: { ids?: string[] } = {}): Promise<Job[]> {
  const mine = actor.role === "administrator" ? sql`true` : sql`j.created_by = ${actor.id}`;
  const only = options.ids ? sql`and j.id in (${sql.join(options.ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  if (options.ids && options.ids.length === 0) return [];
  return rows<Row>(await tx.execute(sql`${select} where ${mine} ${only} order by j.created_at desc limit 100`)).map((row) => view(row, actor));
}
export async function getJob(tx: Tx, actor: Actor, id: string): Promise<Job> {
  const found = (await listJobs(tx, actor, { ids: [id] }))[0];
  if (!found) throw notFound("That piece of background work no longer exists.");
  return found;
}

// ---- asking for a job, and asking it to stop --------------------------------

const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export type JobStartInput = { kind: string; payload: unknown };
export function parseJobStart(payload: unknown): JobStartInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (typeof source.kind !== "string" || !kinds.has(source.kind)) throw validation([{ path: "kind", message: "That kind of background work is not supported." }]);
  return { kind: source.kind, payload: source.payload };
}
export async function runJobStart(tx: Tx, actor: Actor, input: JobStartInput) {
  const accepted = await kindOf(input.kind)!.accept(tx, actor, input.payload);
  const created = rows<{ id: string }>(
    await tx.execute(sql`insert into jobs (kind, lab_id, payload, created_by) values (${input.kind}, ${accepted.labId ?? null}, ${JSON.stringify(accepted.payload ?? {})}::jsonb, ${actor.id}) returning id`),
  )[0]!;
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, 'job.start', 'job', ${created.id}, ${accepted.labId ?? null}, ${JSON.stringify({ kind: input.kind })}::jsonb)`);
  // The worker is woken once this transaction has had time to commit; anyone looking at the job wakes it too.
  setTimeout(wake, 150).unref?.();
  return { job: await getJob(tx, actor, created.id) };
}

export type JobRef = { id: string };
export function parseJobRef(payload: unknown): JobRef {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.id)) throw validation([{ path: "id", message: "That piece of background work no longer exists." }]);
  return { id: source.id };
}
/** Stops a job. One that has not started is cancelled at once; one that is running stops before its next step. What it has already saved stays saved. */
export async function runJobCancel(tx: Tx, actor: Actor, input: JobRef) {
  const found = rows<{ status: JobStatus; created_by: string }>(await tx.execute(sql`select status, created_by from jobs where id = ${input.id} for update`))[0];
  if (!found) throw notFound("That piece of background work no longer exists.");
  if (found.created_by !== actor.id && actor.role !== "administrator") throw forbidden("Only the person who started it, or an administrator, can stop it.");
  if (found.status === "queued") await tx.execute(sql`update jobs set status = 'cancelled', cancel_requested = true, finished_at = now(), message = 'Cancelled before it started.' where id = ${input.id}`);
  else if (found.status === "running") await tx.execute(sql`update jobs set cancel_requested = true where id = ${input.id}`);
  else throw conflict("JOB_FINISHED", "It has already finished, so there is nothing to stop.");
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, 'job.cancel', 'job', ${input.id}, '{}'::jsonb)`);
  return { job: await getJob(tx, actor, input.id) };
}

// ---- the worker --------------------------------------------------------------

let working: Promise<void> | null = null;

/** Wakes the worker without caring whether that works: a job that is not picked up now is picked up by the next look at it. */
function wake() {
  try {
    kick().catch((error: unknown) => console.error("[jobs] the worker stopped", error));
  } catch {
    // No database is configured for this process (a test harness that drives the worker itself).
  }
}

/** Starts the worker if it is not already going. Safe to call from anywhere, any number of times. */
export function kick(db: Db = getDb()): Promise<void> {
  working ??= drain(db).finally(() => {
    working = null;
  });
  return working;
}

type Claimed = { id: string; kind: string; payload: unknown; state: unknown; done: number; created_by: string };
async function drain(db: Db) {
  for (;;) {
    // A queued job, or a running one whose worker has gone quiet (the host was stopped half way).
    const job = rows<Claimed>(
      await db.execute(sql`
        update jobs set status = 'running', started_at = coalesce(started_at, now()), heartbeat_at = now()
        where id = (
          select id from jobs
          where status = 'queued' or (status = 'running' and (heartbeat_at is null or heartbeat_at < now() - ${STALE}))
          order by created_at limit 1 for update skip locked)
        returning id, kind, payload, state, done, created_by`),
    )[0];
    if (!job) return;
    await runOne(db, job);
  }
}

async function runOne(db: Db, job: Claimed) {
  const finish = (status: JobStatus, fields: { message?: string | null; error?: string | null; result?: unknown; fileId?: string | null }) =>
    db.execute(sql`
      update jobs set status = ${status}, finished_at = now(), heartbeat_at = now(),
        message = coalesce(${fields.message ?? null}, message), error = ${fields.error ?? null},
        result = coalesce(${fields.result === undefined ? null : JSON.stringify(fields.result)}::jsonb, result), file_id = coalesce(${fields.fileId ?? null}, file_id)
      where id = ${job.id}`);
  // While a long step runs, the row keeps saying that someone is still working on it.
  const beat = setInterval(() => void db.execute(sql`update jobs set heartbeat_at = now() where id = ${job.id} and status = 'running'`).catch(() => undefined), 20_000);
  try {
    const kind = kindOf(job.kind);
    const actor = await loadActor(db, job.created_by);
    if (!kind || !actor) throw new AppError(409, "JOB_UNRUNNABLE", !kind ? "This version of Asset Management cannot do this kind of work." : "The person who asked for this no longer has an account.");
    const outcome = await kind.run({
      db,
      id: job.id,
      actor,
      payload: job.payload,
      state: job.state ?? null,
      done: job.done,
      async progress(update) {
        const now = rows<{ cancel: boolean }>(
          await db.execute(sql`
            update jobs set done = ${update.done}, total = coalesce(${update.total ?? null}, total), message = coalesce(${update.message ?? null}, message),
              state = coalesce(${update.state === undefined ? null : JSON.stringify(update.state)}::jsonb, state), heartbeat_at = now()
            where id = ${job.id} returning cancel_requested as cancel`),
        )[0];
        if (!now || now.cancel) throw new Cancelled();
      },
    });
    await finish("done", { message: outcome.message ?? "Finished.", result: outcome.result, fileId: outcome.fileId });
  } catch (error) {
    if (error instanceof Cancelled) await finish("cancelled", { message: "Stopped. What had already been saved stays saved." });
    else if (error instanceof AppError) await finish("failed", { error: error.issues[0]?.message ?? error.message });
    else {
      const ref = `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      console.error(`[job ${job.id}] ${ref}`, error);
      await finish("failed", { error: `Something went wrong on the Asset Management host (${ref}). What had already been saved stays saved.` });
    }
  } finally {
    clearInterval(beat);
  }
}
