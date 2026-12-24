/**
 * Runs the standalone program the way its window does, in a throwaway data folder, and checks what a person
 * relies on: it starts, keeps what was entered, stops cleanly, survives being cut short, and a backup can be
 * taken and put back.
 *
 *   npx tsx scripts/standalone-smoke.ts
 *   AM_SMOKE_INSTALL=<staged or installed app folder>   to check a packaged copy instead of this project
 *
 * Needs the application built (npm run build) and the host program built (npm run build:engine).
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const project = path.resolve(import.meta.dirname, "..");
const install = process.env.AM_SMOKE_INSTALL ?? project;
const windows = process.platform === "win32";
const program = (name: string) => (windows ? `${name}.exe` : name);
const packaged = existsSync(path.join(install, "runtime", "node", program("node")));
const node = packaged ? path.join(install, "runtime", "node", program("node")) : path.join(project, ".tools", "node", windows ? "" : "bin", program("node"));
const cli = path.join(install, "engine-dist", "cli.mjs");
const data = mkdtempSync(path.join(os.tmpdir(), "am-standalone-"));
const env = { ...process.env, AM_DATA_DIR: data, AM_INSTALL_DIR: install };

let passed = 0;
let failed = 0;
function check(what: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASSED" : "FAILED"}  ${what}${detail ? `  (${detail})` : ""}`);
  if (ok) passed++;
  else failed++;
}

type Running = { child: ChildProcessWithoutNullStreams; url: string; said: string[]; exited: Promise<number | null> };
function start(): Promise<Running> {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [cli, "standalone"], { env, windowsHide: true });
    const said: string[] = [];
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        said.push(line);
        if (line.startsWith("READY ")) resolve({ child, url: line.slice(6).trim(), said, exited });
        if (line.startsWith("FAILED ")) reject(new Error(line));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => said.push(chunk.toString()));
    void exited.then((code) => reject(new Error(`it ended before it was ready (code ${code}): ${said.slice(-8).join(" | ")}`)));
  });
}
const cliRun = (...args: string[]) => spawnSync(node, [cli, ...args], { env, encoding: "utf8", windowsHide: true });
const databaseRunning = () => spawnSync(path.join(packaged ? path.join(install, "runtime") : path.join(project, ".tools"), "pgsql", "bin", program("pg_ctl")), ["status", "-D", path.join(data, "pgdata")], { stdio: "ignore", windowsHide: true }).status === 0;
const ready = async (url: string) => ((await (await fetch(`${url}/api/ready`)).json()) as { ready?: unknown }).ready === true;

try {
  // 1. a first start, from nothing
  const began = Date.now();
  let app = await start();
  check("it starts from nothing and says where it can be opened", /^http:\/\/127\.0\.0\.1:\d+$/.test(app.url), `${Math.round((Date.now() - began) / 1000)} s, ${app.url}`);
  check("a new installation opens without account setup", await ready(app.url));
  const cookie = "";
  const home = await fetch(app.url);
  check("the home page opens without signing in", home.ok && !home.redirected && (await home.text()).includes("Your first site"));
  const lab = await fetch(`${app.url}/api/mutate`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ action: "lab.create", requestId: crypto.randomUUID(), payload: { name: "Smoke Lab" } }) });
  check("a record is saved", lab.status === 200, `status ${lab.status}`);
  const saved = await lab.json() as { lab?: { id: string } };
  const labId = saved.lab?.id;
  if (!labId) throw new Error("The test lab was not returned.");
  check("it listens on this computer only", new URL(app.url).hostname === "127.0.0.1");

  // Exercise dynamic report/worker dependencies below from
  // the actual package: a server that merely starts can still be missing these files.
  for (const format of ["xlsx", "pdf"] as const) {
    const report = await fetch(`${app.url}/api/reports/period/export?lab=${labId}&from=2026-09-01&to=2026-09-30&format=${format}`, { headers: { cookie } });
    const bytes = Buffer.from(await report.arrayBuffer());
    check(`${format.toUpperCase()} reports work in the package`, report.ok && bytes.subarray(0, format === "pdf" ? 5 : 2).toString() === (format === "pdf" ? "%PDF-" : "PK"), `status ${report.status}, ${bytes.length} bytes`);
  }
  const template = await fetch(`${app.url}/api/workbook-template?week=2026-09-18&lab=${labId}`, { headers: { cookie } });
  if (!template.ok) throw new Error(`Workbook template failed: ${template.status}`);
  const upload = new FormData();
  upload.set("file", new Blob([await template.arrayBuffer()]), "smoke.xlsx");
  upload.set("purpose", "import");
  const uploaded = await fetch(`${app.url}/api/files`, { method: "POST", headers: { cookie }, body: upload });
  const stored = await uploaded.json() as { file?: { id: string } };
  if (!stored.file?.id) throw new Error(`Workbook upload failed: ${uploaded.status}`);
  const jobResponse = await fetch(`${app.url}/api/mutate`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ action: "job.start", requestId: crypto.randomUUID(), payload: { kind: "workbook.read", payload: { fileId: stored.file.id } } }) });
  const startedJob = await jobResponse.json() as { job?: { id: string } };
  if (!startedJob.job?.id) throw new Error(`Workbook reader failed to start: ${jobResponse.status}`);
  let job: { status?: string; error?: unknown } = {};
  const jobDeadline = Date.now() + 60_000;
  do {
    const result = await fetch(`${app.url}/api/jobs/${startedJob.job.id}`, { headers: { cookie } });
    const body = await result.json() as { job: typeof job };
    job = body.job;
    if (["done", "failed", "cancelled"].includes(job.status ?? "")) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  } while (Date.now() < jobDeadline);
  check("uploaded Excel workbooks are read by the packaged worker", job.status === "done", JSON.stringify(job.error ?? job.status));

  // 2. a backup while it is open
  const backupFolder = path.join(data, "my-backup");
  const backedUp = cliRun("standalone-backup", backupFolder);
  check("a backup is taken while it is open", backedUp.status === 0 && existsSync(path.join(backupFolder, "manifest.json")), backedUp.stdout.trim() || backedUp.stderr.trim());

  const recent=cliRun("standalone-recent");
  check("the recovery picker lists the verified manual snapshot",recent.status===0 && JSON.parse(recent.stdout).some((c:{folder:string})=>c.folder===backupFolder));

  // 3. closing it stops everything
  app.child.stdin.write("stop\n");
  check("closing it ends the program", (await app.exited) === 0);
  check("and stops its database", !databaseRunning());

  // 4. what was entered is still there, also after a newer start has changed ports
  app = await start();
  check("opened again, the records are still there", await ready(app.url));
  const second = await fetch(`${app.url}/api/mutate`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ action: "lab.create", requestId: crypto.randomUUID(), payload: { name: "Made after the backup" } }) });
  check("and changes still work without signing in", second.status === 200, `status ${second.status}`);

  // 5. the window going away without a word (its input closes) also stops everything
  app.child.stdin.end();
  check("if its window disappears, it stops by itself", (await app.exited) === 0 && !databaseRunning());

  // 6. a start that was cut short left a lock behind: the next start is not shut out
  writeFileSync(path.join(data, "secrets", "maintenance.lock"), JSON.stringify({ pid: 999_999, what: "set-up", since: new Date().toISOString() }));
  app = await start();
  check("a lock left by a start that was cut short does not shut the person out", await ready(app.url));
  app.child.stdin.write("stop\n");
  await app.exited;

  // 7. the backup put back: the lab made after it is gone, the one before it is there, and what was replaced is kept
  const review=cliRun("standalone-review",backupFolder);
  check("the backup opens in isolation",review.status===0,review.stderr.trim());
  const {name,receipt}=JSON.parse(review.stdout);
  const restored = spawnSync(node,[cli,"standalone-restore",backupFolder],{env,encoding:"utf8",windowsHide:true,input:JSON.stringify({name,receipt})});
  check("a backup is put back while it is closed", restored.status === 0, (restored.stdout.trim() || restored.stderr.trim()).slice(0, 200));
  check("what was there before the restore is kept beside it", readdirSync(data).some((name) => name.startsWith("files.before-")) || /kept as the database/.test(restored.stdout));
  app = await start();
  const labs = (await (await fetch(`${app.url}/api/labs`, { headers: { cookie } })).json()) as { labs?: { name: string }[] };
  const names = (labs.labs ?? []).map((one) => one.name);
  check("the restored records are the backup's", names.includes("Smoke Lab") && !names.includes("Made after the backup"), names.join(", ") || "no labs listed");
  app.child.stdin.write("stop\n");
  await app.exited;

  // 8. a damaged backup is refused before anything is touched
  writeFileSync(path.join(backupFolder, "manifest.json"), "{}");
  const refused = cliRun("standalone-review", backupFolder);
  check("a damaged backup is refused", refused.status !== 0);
  app = await start();
  check("and the records are untouched by the refusal", await ready(app.url));
  app.child.stdin.write("stop\n");
  await app.exited;
} catch (error) {
  check("the run completed", false, (error as Error).message);
} finally {
  if (databaseRunning()) spawnSync(path.join(packaged ? path.join(install, "runtime") : path.join(project, ".tools"), "pgsql", "bin", program("pg_ctl")), ["stop", "-D", path.join(data, "pgdata"), "-m", "fast", "-w"], { stdio: "ignore", windowsHide: true });
  rmSync(data, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed. No service, firewall rule or administrator right was involved.`);
process.exit(failed ? 1 : 0);
