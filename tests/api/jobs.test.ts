import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { fileBytes, requireFileRead, storeFile } from "@/lib/server/files";
import "@/lib/server/job-kinds";
import { getJob, kick, listJobs, registerJob, type Job } from "@/lib/server/jobs";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type Started = { job: Job };
let t: TestDb;
let lab: string;
let tech: Actor;
let other: Actor;
let dir: string;
const steps: number[] = [];
let afterStep: (step: number) => Promise<void> = async () => undefined;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const start = (kind: string, payload: unknown, actor: Actor = tech) => mutate<Started>(t.db, actor, "job.start", { kind, payload });
/** Runs the worker until nothing is waiting. */
const work = () => kick(t.db);

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_jobs");
  lab = (await addLab(t, "Job Lab")).lab.id;
  tech = await addUser(t, "technician", "Job Tech", [lab]);
  other = await addUser(t, "technician", "Other Tech", []);
  // Background work only runs for someone who has chosen their own password (the screens do not let anyone else start it).
  await t.owner.query("update users set must_change_password = false where id = any($1::uuid[])", [[tech.id, other.id]]);
  await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Job PC", tracking: "individual" });
  // A job of five steps that remembers which step is next, as a real import does.
  registerJob<{ steps: number }, { next: number }>("test.steps", {
    title: (payload) => `Test of ${payload.steps} steps`,
    accept: async (_tx, _actor, payload) => ({ payload: payload as { steps: number } }),
    async run({ payload, state, progress }) {
      for (let step = state?.next ?? 0; step < payload.steps; step++) {
        steps.push(step);
        await afterStep(step);
        await progress({ done: step + 1, total: payload.steps, state: { next: step + 1 } });
      }
      return { result: { finished: payload.steps }, message: "All steps done." };
    },
  });
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("an export is prepared away from the request, kept as a file, and only its owner or an administrator can fetch it", async () => {
  expect((await failure(start("export.period", { labId: lab, from: "2026-09-01", to: "2026-09-30", format: "xlsx" }, other))).status).toBe(403);
  expect((await failure(start("export.period", { labId: lab, from: "2026-09-01", to: "2026-09-30", format: "docx" }))).issues[0]?.path).toBe("format");
  expect((await failure(start("no.such.kind", {}))).issues[0]?.path).toBe("kind");

  const asked = (await start("export.period", { labId: lab, from: "2026-09-01", to: "2026-09-30", format: "xlsx" })).job;
  expect(asked).toMatchObject({ status: "queued", done: 0, mine: true, file: null });
  await work();
  const done = await getJob(t.db, tech, asked.id);
  expect(done).toMatchObject({ status: "done", done: 1, total: 2, message: "Ready to download.", error: null });
  expect(done.file!.name).toMatch(/\.xlsx$/);

  const file = await requireFileRead(t.db, tech, done.file!.id);
  const bytes = await fileBytes(file);
  expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK"); // a real workbook
  expect((await failure(requireFileRead(t.db, other, done.file!.id))).status).toBe(403);
  await requireFileRead(t.db, t.admin, done.file!.id);
  expect((await failure(getJob(t.db, other, asked.id))).status).toBe(404);
  expect((await listJobs(t.db, t.admin)).some((job) => job.id === asked.id && !job.mine)).toBe(true);
});

test("asking twice with the same request starts one job; a job that has not started is cancelled at once", async () => {
  const requestId = "11111111-1111-4111-8111-111111111111";
  const first = await mutate<Started>(t.db, tech, "job.start", { kind: "test.steps", payload: { steps: 5 } }, requestId);
  const again = await mutate<Started>(t.db, tech, "job.start", { kind: "test.steps", payload: { steps: 5 } }, requestId);
  expect(again.job.id).toBe(first.job.id);
  expect((await failure(mutate(t.db, other, "job.cancel", { id: first.job.id }))).status).toBe(403);
  const cancelled = (await mutate<Started>(t.db, tech, "job.cancel", { id: first.job.id })).job;
  expect(cancelled.status).toBe("cancelled");
  steps.length = 0;
  await work();
  expect(steps).toEqual([]); // it never ran
  expect((await failure(mutate(t.db, tech, "job.cancel", { id: first.job.id }))).code).toBe("JOB_FINISHED");
});

test("a running job stops before its next step when asked, and keeps what it had done", async () => {
  const job = (await start("test.steps", { steps: 5 })).job;
  steps.length = 0;
  afterStep = async (step) => {
    if (step === 1) await mutate(t.db, tech, "job.cancel", { id: job.id });
  };
  await work();
  afterStep = async () => undefined;
  expect(steps).toEqual([0, 1]); // step 2 was never started
  expect(await getJob(t.db, tech, job.id)).toMatchObject({ status: "cancelled", done: 2 }); // both finished steps are on record
});

test("a job interrupted by the host stopping carries on from the step it had reached", async () => {
  const job = (await start("test.steps", { steps: 5 })).job;
  // The host stopped after saving step 3: the row says running, three done, and nobody has touched it for a while.
  await t.owner.query(`update jobs set status = 'running', started_at = now() - interval '10 minutes', heartbeat_at = now() - interval '10 minutes', done = 3, total = 5, state = '{"next":3}' where id = $1`, [job.id]);
  expect(await getJob(t.db, tech, job.id)).toMatchObject({ status: "running", done: 3 });
  steps.length = 0;
  await work();
  expect(steps).toEqual([3, 4]); // steps 0 to 2 were not done again
  expect(await getJob(t.db, tech, job.id)).toMatchObject({ status: "done", done: 5, total: 5, result: { finished: 5 }, message: "All steps done." });
});

test("a job that fails says why, and a failure inside the host is not shown raw", async () => {
  registerJob("test.refused", { title: () => "Refused", accept: async () => ({ payload: {} }), run: async () => { throw new AppError(409, "NOPE", "The workbook has changed since it was read."); } });
  registerJob("test.broken", { title: () => "Broken", accept: async () => ({ payload: {} }), run: async () => { throw new TypeError("secret internal detail"); } });
  const refused = (await start("test.refused", {})).job;
  const broken = (await start("test.broken", {})).job;
  const quiet = console.error;
  console.error = () => undefined;
  await work();
  console.error = quiet;
  expect(await getJob(t.db, tech, refused.id)).toMatchObject({ status: "failed", error: "The workbook has changed since it was read." });
  const shown = await getJob(t.db, tech, broken.id);
  expect(shown.status).toBe("failed");
  expect(shown.error).toMatch(/^Something went wrong on the Asset Management host \(ERR-[A-Z0-9]+\)/);
  expect(shown.error).not.toContain("secret");
});

test("files are identified by their contents, not by their name or what the sender claims", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
  const stored = await storeFile(t.db, tech, { name: "C:\\photos\\crack \"1\".png", bytes: png, purpose: "assessment" });
  expect(stored).toMatchObject({ mime: "image/png", name: "crack _1_.png", size: 40 });
  expect((await fileBytes(await requireFileRead(t.db, tech, stored.id))).equals(png)).toBe(true);
  // a script named like a photo, an empty file, and a photo sent as an import are refused
  expect((await failure(storeFile(t.db, tech, { name: "photo.png", bytes: Buffer.from("<script>alert(1)</script>"), purpose: "assessment" }))).issues[0]?.path).toBe("file");
  expect((await failure(storeFile(t.db, tech, { name: "empty.png", bytes: Buffer.alloc(0), purpose: "assessment" }))).issues[0]?.message).toBe("That file is empty.");
  expect((await failure(storeFile(t.db, t.admin, { name: "photo.png", bytes: png, purpose: "import" }))).issues[0]?.message).toContain("Excel workbook");
  // not attached to anything yet: only the uploader and an administrator can open it
  expect((await failure(requireFileRead(t.db, other, stored.id))).status).toBe(403);
  // the record of a file cannot be rewritten
  await expect(t.owner.query("update files set name = 'x' where id = $1", [stored.id])).rejects.toThrow();
});
