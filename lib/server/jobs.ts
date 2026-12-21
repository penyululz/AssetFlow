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
import { edition } from "@/lib/edition/server";
import type { Permission } from "@/lib/domain/permissions";
import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "./auth";
import { getDb, rows, type Db, type Tx } from "./db";
import { AppError, conflict, forbidden, notFound, validation } from "./errors";
import { isUuid, iso } from "./query-helpers";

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
/** Thrown inside a job when another worker has taken it over (this one went quiet for too long). This worker must write nothing more. */
export class Superseded extends Error {}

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
  /**
   * Call first inside the transaction of every step that writes. It holds the job (so this worker still owns
   * it until the step commits, and it has not been asked to stop) and returns the person the job runs as, as
   * they are now. Use that person for the step, not `actor`, which is who they were when the run started.
   */
  guard(tx: Tx): Promise<Actor>;
};
export type JobKind<P = unknown, S = unknown> = {
  title(payload: P): string;
  /**
   * What the author must hold, at the job's site, to start the job and for each of its steps in a hosted workspace
   * (3.4 Stage 2). A kind without one cannot be started there.
   */
  permission?: Permission;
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
/** The registered kind. */
export const jobKind = kindOf;

const STALE = sql`interval '90 seconds'`;

type Row = {lab_id:string|null;interrupted:boolean} & Omit<Job, "title" | "file" | "mine"> & { payload: unknown; fileId: string | null; fileName: string | null; ownerId: string };
const select = sql`
  select j.id, j.kind, j.lab_id, (j.status='running' and (j.heartbeat_at is null or j.heartbeat_at < now()-${STALE})) as interrupted, j.status, j.done, j.total, j.message, j.result, j.error, j.payload, j.cancel_requested as "cancelRequested",
    j.file_id as "fileId", f.name as "fileName", u.name as "createdBy", j.created_by as "ownerId",
    ${iso(sql`j.created_at`)} as "createdAt", ${iso(sql`j.started_at`)} as "startedAt", ${iso(sql`j.finished_at`)} as "finishedAt"
  from jobs j join users u on u.id = j.created_by left join files f on f.id = j.file_id`;
const view = (row: Row, actor: Actor): Job => {
  const { payload, fileId, fileName, ownerId, ...rest } = row;
  return { ...rest, title: kindOf(row.kind)?.title(payload) ?? row.kind, file: fileId ? { id: fileId, name: fileName ?? "file" } : null, mine: ownerId === actor.id };
};

/** Standalone retains former jobs. Hosted jobs belong to their author, subject to current permissions. */
export async function listJobs(tx: Tx, actor: Actor, options: { ids?: string[] } = {}): Promise<Job[]> {
  const only = options.ids ? sql`and j.id in (${sql.join(options.ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  if (options.ids && options.ids.length === 0) return [];
  const limits=await edition.jobs.visible(tx,actor);
  return rows<Row>(await tx.execute(sql`${select} where true ${only} ${limits?.where ?? sql``} order by j.created_at desc limit 100`))
    .filter(row=>!limits || limits.allows(row)).map(row=>view(row,actor));
}
export async function getJob(tx: Tx, actor: Actor, id: string): Promise<Job> {
  const found = (await listJobs(tx, actor, { ids: [id] }))[0];
  if (!found) throw notFound("That piece of background work no longer exists.");
  return found;
}

// ---- asking for a job, and asking it to stop --------------------------------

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
  await getJob(tx,actor,input.id);
  const found = rows<{ status: JobStatus; created_by: string }>(await tx.execute(sql`select status, created_by from jobs where id = ${input.id} for update`))[0];
  if (!found) throw notFound("That piece of background work no longer exists.");
  if (found.status === "queued") await tx.execute(sql`update jobs set status = 'cancelled', cancel_requested = true, finished_at = now(), message = 'Cancelled before it started.' where id = ${input.id}`);
  else if (found.status === "running") await tx.execute(sql`update jobs set cancel_requested = true where id = ${input.id}`);
  else throw conflict("JOB_FINISHED", "It has already finished, so there is nothing to stop.");
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, 'job.cancel', 'job', ${input.id}, '{}'::jsonb)`);
  return { job: await getJob(tx, actor, input.id) };
}

// ---- the worker --------------------------------------------------------------

let working: Promise<void> | null = null;

/** Starts the worker if it is not already going. Safe to call from anywhere, any number of times. */
export function kick(db: Db = getDb()): Promise<void> {
  working ??= drain(db).finally(() => {
    working = null;
  });
  return working;
}

let timer: ReturnType<typeof setInterval> | null = null;
/**
 * Keeps looking for work every 15 seconds for as long as the host runs, whether or not anybody has a page
 * open. This is what picks up a job whose worker went quiet, and a job queued a moment before a restart.
 * Called once when the host starts; calling it again does nothing.
 */
export function startWorker() {
  if (timer) return;
  const look = () => {
    try {
      kick().catch((error: unknown) => console.error("[jobs] the worker stopped", error));
    } catch (error) {
      console.error("[jobs] the worker could not start", error);
    }
  };
  timer = setInterval(look, 15_000);
  timer.unref?.();
  look();
}

type Claimed = { id: string; kind: string; payload: unknown; state: unknown; done: number; created_by: string; claim_token: string; lab_id: string | null };
async function drain(db: Db) {
  for (;;) {
    // A queued job, or a running one whose worker has gone quiet (the host was stopped half way). Each claim
    // gets a new token; only the holder of the current token may write to the job from then on.
    const job = rows<Claimed>(
      await db.execute(sql`
        update jobs set status = 'running', started_at = coalesce(started_at, now()), heartbeat_at = clock_timestamp(), claim_token = gen_random_uuid()
        where id = (
          select id from jobs
          where status = 'queued' or (status = 'running' and (heartbeat_at is null or heartbeat_at < now() - ${STALE}))
          order by created_at limit 1 for update skip locked)
        returning id, kind, payload, state, done, created_by, claim_token, lab_id`),
    )[0];
    if (!job) return;
    await runOne(db, job);
  }
}

/**
 * The person a job runs as, as they are NOW: still an active author. In a hosted workspace also an active account that
 * still holds the kind's permission at the job's site; anything else stops the job at its next step.
 */
async function currentActor(tx: Tx, job: Claimed): Promise<Actor> {
  const actor = await loadActor(tx, job.created_by);
  if (!actor) throw forbidden("The person who asked for this is no longer active, so it was stopped.");
  await edition.jobs.recheck(tx, job);
  return actor;
}

async function runOne(db: Db, job: Claimed) {
  // Every write to the job names the claim. No row back means another worker has taken the job over: this one stops and writes nothing more.
  const mine = sql`id = ${job.id} and claim_token = ${job.claim_token}::uuid and status = 'running'`;
  const finish = (status: JobStatus, fields: { message?: string | null; error?: string | null; result?: unknown; fileId?: string | null }) =>
    db.execute(sql`
      update jobs set status = ${status}, finished_at = now(), heartbeat_at = clock_timestamp(),
        message = coalesce(${fields.message ?? null}, message), error = ${fields.error ?? null},
        result = coalesce(${fields.result === undefined ? null : JSON.stringify(fields.result)}::jsonb, result), file_id = coalesce(${fields.fileId ?? null}, file_id)
      where ${mine}`);
  // While a long step runs, the row keeps saying that someone is still working on it.
  const beat = setInterval(() => void db.execute(sql`update jobs set heartbeat_at = clock_timestamp() where ${mine}`).catch(() => undefined), 20_000);
  try {
    const kind = kindOf(job.kind);
    if (!kind) throw new AppError(409, "JOB_UNRUNNABLE", "This version of AssetFlow cannot do this kind of work.");
    const actor = await currentActor(db, job);
    const outcome = await kind.run({
      db,
      id: job.id,
      actor,
      payload: job.payload,
      state: job.state ?? null,
      done: job.done,
      async progress(update) {
        await currentActor(db,job);
        const now = rows<{ cancel: boolean }>(
          await db.execute(sql`
            update jobs set done = ${update.done}, total = coalesce(${update.total ?? null}, total), message = coalesce(${update.message ?? null}, message),
              state = coalesce(${update.state === undefined ? null : JSON.stringify(update.state)}::jsonb, state), heartbeat_at = clock_timestamp()
            where ${mine} returning cancel_requested as cancel`),
        )[0];
        if (!now) throw new Superseded();
        if (now.cancel) throw new Cancelled();
      },
      async guard(tx) {
        // The job row is held until this step's transaction ends, so the claim cannot change hands in the middle of it.
        const held = rows<{ status: string; token: string | null; cancel: boolean }>(await tx.execute(sql`select status, claim_token::text as token, cancel_requested as cancel from jobs where id = ${job.id} for update`))[0];
        if (!held || held.status !== "running" || held.token !== job.claim_token) throw new Superseded();
        if (held.cancel) throw new Cancelled();
        // The author is held too: a deactivation waits for this step, and the next step sees it.
        await tx.execute(sql`select id from users where id = ${job.created_by} for share`);
        return currentActor(tx, job);
      },
    });
    await finish("done", { message: outcome.message ?? "Finished.", result: outcome.result, fileId: outcome.fileId });
  } catch (error) {
    if (error instanceof Superseded) return; // another worker owns the job now; its state is not this worker's to write
    if (error instanceof Cancelled) await finish("cancelled", { message: "Stopped. What had already been saved stays saved." });
    else if (error instanceof AppError) await finish("failed", { error: error.issues[0]?.message ?? error.message });
    else {
      const ref = `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      console.error(`[job ${job.id}] ${ref}`, error);
      await finish("failed", { error: `Something went wrong in AssetFlow (${ref}). What had already been saved stays saved.` });
    }
  } finally {
    clearInterval(beat);
  }
}