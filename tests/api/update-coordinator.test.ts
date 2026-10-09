/**
 * The installer's and uninstaller's handling of a host's services and maintenance lock
 * (desktop/build/update-coordinator.ps1), run as the installer runs it.
 *
 * Windows' own service command is replaced by a stand-in that keeps each service's state in a file, so no
 * real service is asked about, stopped or started. What is NOT covered here: the NSIS script that calls
 * these steps, real services and their accounts, and the older version's uninstaller as a real program.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { clearRepairState, readRepairState, servicesToStart } from "../../hosting/services";

const script = path.resolve(import.meta.dirname, "../../desktop/build/update-coordinator.ps1");
const SERVICES = ["AssetManagementDatabase", "AssetManagementApp", "AssetManagementGateway"];
let dir: string;
let lock: string;
let sc: string;

const standIn = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [verb, name] = process.argv.slice(2);
if (verb === "query") appendFileSync(path.join(import.meta.dirname, "asked.txt"), (existsSync(path.join(import.meta.dirname, "secrets", "maintenance.lock")) ? "locked" : "unlocked") + "\\n");
const at = (suffix = "") => path.join(import.meta.dirname, "services", name + suffix);
if (existsSync(at(".broken"))) process.exit(5);
if (!existsSync(at())) { console.log("The specified service does not exist as an installed service."); process.exit(1060); }
const state = readFileSync(at(), "utf8").trim();
if (verb === "query") console.log("SERVICE_NAME: " + name + "\\n        STATE              : " + (state === "running" ? "4  RUNNING" : "1  STOPPED") + "\\n        SERVICE_EXIT_CODE  : 1060");
if (verb === "stop" && !existsSync(at(".stuck"))) writeFileSync(at(), "stopped");
if (verb === "start" && !existsSync(at(".nostart"))) writeFileSync(at(), "running");
`;

const service = (name: string, suffix = "") => path.join(dir, "services", name + suffix);
const states = () => SERVICES.map((name) => (existsSync(service(name)) ? readFileSync(service(name), "utf8") : "absent"));
function run(step: string, token: string | null, more: string[] = []) {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Do", step, "-DataDir", dir, "-ScExe", sc, "-WaitSeconds", "2", ...more], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, AM_LOCK_TOKEN: token ?? "" },
  });
  return { code: result.status, said: result.stdout.trim() };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "am-coordinator-"));
  for (const part of ["secrets", "config", "services"]) mkdirSync(path.join(dir, part));
  lock = path.join(dir, "secrets", "maintenance.lock");
  writeFileSync(path.join(dir, "fake-sc.mjs"), standIn);
  sc = path.join(dir, "fake-sc.cmd");
  writeFileSync(sc, `@"${process.execPath}" "%~dp0fake-sc.mjs" %*\r\n`);
  for (const name of SERVICES) writeFileSync(service(name), "running");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("P01: the lock is created only if it is not there, and one that is there is never written over", () => {
  const first = run("acquire", "{first}");
  expect(first).toEqual({ code: 0, said: SERVICES.join(",") });
  const written = readFileSync(lock, "utf8");
  expect(JSON.parse(written)).toMatchObject({ token: "{first}", what: "an update by the installer", wasRunning: SERVICES });
  // a second installer
  const second = run("acquire", "{second}");
  expect(second.code).toBe(2);
  expect(second.said).toMatch(/is running on this host \(an update by the installer\)/);
  expect(readFileSync(lock, "utf8")).toBe(written);
  // a backup that got there first: its lock is left exactly as it is, and nothing is stopped
  const theirs = JSON.stringify({ pid: 4242, what: "a backup", since: "2026-10-09T00:00:00.000Z" });
  writeFileSync(lock, theirs);
  expect(run("acquire", "{third}").code).toBe(2);
  expect(run("stop", "{third}").code).toBe(4);
  expect(run("recover", "{third}").code).toBe(4);
  expect(run("release", "{third}").code).toBe(4);
  expect(readFileSync(lock, "utf8")).toBe(theirs);
  expect(states()).toEqual(["running", "running", "running"]);
  // no token, no lock
  rmSync(lock);
  expect(run("acquire", null).code).toBe(3);
  expect(existsSync(lock)).toBe(false);
});

test("a question Windows cannot answer is not taken to mean the service is absent: nothing is locked or stopped", () => {
  writeFileSync(service("AssetManagementApp", ".broken"), "");
  const result = run("acquire", "{t}");
  expect(result.code).toBe(1);
  expect(result.said).toMatch(/could not say what state the service AssetManagementApp/);
  expect(existsSync(lock)).toBe(false);
});

test("P04: when one service will not stop, the ones already stopped are started again from the saved state", () => {
  writeFileSync(service("AssetManagementDatabase"), "stopped"); // stopped on purpose before the update
  expect(run("acquire", "{t}")).toEqual({ code: 0, said: "AssetManagementApp,AssetManagementGateway" });
  writeFileSync(service("AssetManagementApp", ".stuck"), "");
  const stop = run("stop", "{t}");
  expect(stop.code).toBe(5);
  expect(stop.said).toMatch(/AssetManagementApp did not stop/);
  expect(states()).toEqual(["stopped", "running", "stopped"]); // the gateway had already been stopped
  expect(existsSync(lock)).toBe(true); // still owned while it is put right
  expect(run("recover", "{t}").code).toBe(0);
  expect(states()).toEqual(["stopped", "running", "running"]); // as before: the database is not started
  expect(existsSync(lock)).toBe(false);
});

test("a recovery that cannot start a service says so where it can be found, and gives up the lock so repair can run", () => {
  expect(run("acquire", "{t}").code).toBe(0);
  expect(run("stop", "{t}").code).toBe(0);
  expect(states()).toEqual(["stopped", "stopped", "stopped"]);
  writeFileSync(service("AssetManagementGateway", ".nostart"), "");
  const recover = run("recover", "{t}");
  expect(recover.code).toBe(6);
  expect(recover.said).toMatch(/these could not be started again: AssetManagementGateway/);
  expect(states()).toEqual(["running", "running", "stopped"]);
  expect(existsSync(lock)).toBe(false);
  // R01: what was MEANT to be running is written down, in a form that is read, not parsed out of a sentence
  const repair = readRepairState(dir)!;
  expect(repair).toMatchObject({ wasRunning: SERVICES, failed: ["AssetManagementGateway"], phase: "prepared" });
  // "Repair" in the launcher is a plain set-up: it sees two services running. Without the record it would start
  // only those two and call the host repaired; with it, all three.
  const runningNow = ["AssetManagementDatabase", "AssetManagementApp"];
  expect(servicesToStart({ completedBefore: true, wasRunning: runningNow })).toEqual(runningNow);
  expect(servicesToStart({ completedBefore: true, wasRunning: runningNow, repair: repair.wasRunning })).toEqual(SERVICES);
  // ...and so does the next run of the installer: its lock records the intention, not what happens to be running
  expect(run("acquire", "{next}")).toEqual({ code: 0, said: SERVICES.join(",") });
  expect(JSON.parse(readFileSync(lock, "utf8")).wasRunning).toEqual(SERVICES);
  // a service that had been stopped on purpose before the failed update stays out of the intention
  clearRepairState(dir);
  expect(readRepairState(dir)).toBeNull();
});

test("a repair record that cannot be understood stops set-up and the installer; it is never ignored", () => {
  writeFileSync(path.join(dir, "config", "repair-state.json"), JSON.stringify({ wasRunning: ["Spooler"], failed: [], phase: "prepared" }));
  expect(() => readRepairState(dir)).toThrow(/not one of this host.s services/);
  const result = run("acquire", "{t}");
  expect(result.code).toBe(1);
  expect(existsSync(lock)).toBe(false);
  expect(states()).toEqual(["running", "running", "running"]);
  writeFileSync(path.join(dir, "config", "repair-state.json"), "{ not json");
  expect(() => readRepairState(dir)).toThrow(/cannot be read/);
  expect(run("acquire", "{t}").code).toBe(1);
  expect(existsSync(lock)).toBe(false);
});

test("R03: the services are asked about only once the lock is held", () => {
  expect(run("acquire", "{t}").code).toBe(0);
  const asked = readFileSync(path.join(dir, "asked.txt"), "utf8").trim().split("\n");
  expect(asked).toHaveLength(3);
  expect(new Set(asked)).toEqual(new Set(["locked"]));
});

test("R02: after the first program has been touched, an unfinished update starts nothing and leaves what is needed to finish it", () => {
  writeFileSync(service("AssetManagementGateway"), "stopped"); // stopped on purpose
  expect(run("acquire", "{t}").code).toBe(0);
  expect(run("stop", "{t}").code).toBe(0);
  expect(run("phase", "{other}", ["-Phase", "programs-changing"]).code).toBe(4);
  expect(run("phase", "{t}", ["-Phase", "nonsense"]).code).toBe(3);
  expect(run("phase", "{t}", ["-Phase", "programs-changing"]).code).toBe(0);
  expect(JSON.parse(readFileSync(lock, "utf8"))).toMatchObject({ token: "{t}", phase: "programs-changing", wasRunning: ["AssetManagementDatabase", "AssetManagementApp"] });
  const recover = run("recover", "{t}");
  expect(recover.code).toBe(8);
  expect(recover.said).toMatch(/Run the Asset Management installer again/);
  expect(states()).toEqual(["stopped", "stopped", "stopped"]); // a mixture of programs is not started
  expect(readRepairState(dir)).toMatchObject({ wasRunning: ["AssetManagementDatabase", "AssetManagementApp"], failed: [], phase: "programs-changing" });
  expect(existsSync(lock)).toBe(false);
  // put back to "not begun" (the older programs were confirmed in place): then, and only then, a restart
  expect(run("acquire", "{again}").said).toBe("AssetManagementDatabase,AssetManagementApp");
  expect(run("recover", "{again}").code).toBe(0);
  expect(states()).toEqual(["running", "running", "stopped"]);
});

test("R02: an installer that was killed leaves a lock the next run can continue from, and only then", async () => {
  writeFileSync(service("AssetManagementGateway"), "stopped");
  const installer = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
  try {
    expect(run("acquire", "{first}", ["-OwnerPid", String(installer.pid)]).code).toBe(0);
    expect(run("stop", "{first}").code).toBe(0);
    expect(run("phase", "{first}", ["-Phase", "programs-changing"]).code).toBe(0);
    // while that installer is alive its lock is simply held
    expect(run("acquire", "{second}", ["-OwnerPid", String(process.pid)]).code).toBe(2);
    expect(run("acquire", "{second}", ["-OwnerPid", String(process.pid), "-Resume"]).code).toBe(2);
    expect(JSON.parse(readFileSync(lock, "utf8")).token).toBe("{first}");
  } finally {
    installer.kill();
    await new Promise((resolve) => installer.once("exit", resolve));
  }
  const found = run("acquire", "{second}", ["-OwnerPid", String(process.pid)]);
  expect(found.code).toBe(9); // said, and nothing done, until a person chooses to continue
  expect(found.said).toMatch(/An earlier task on this host \(an update by the installer\) did not finish/);
  expect(JSON.parse(readFileSync(lock, "utf8")).token).toBe("{first}");
  const resumed = run("acquire", "{second}", ["-OwnerPid", String(process.pid), "-Resume"]);
  // the intention and the phase are the interrupted run's: everything is stopped now, but two services are meant to run
  expect(resumed).toEqual({ code: 0, said: "AssetManagementDatabase,AssetManagementApp" });
  expect(JSON.parse(readFileSync(lock, "utf8"))).toMatchObject({ token: "{second}", phase: "programs-changing", wasRunning: ["AssetManagementDatabase", "AssetManagementApp"] });
  expect(existsSync(path.join(dir, "secrets")) && readFileSync(lock, "utf8").length > 0).toBe(true);
  // a backup's lock names no installer process: it is never taken over, whatever is asked
  writeFileSync(lock, JSON.stringify({ pid: 999999, what: "a backup", since: "2026-10-09T00:00:00.000Z" }));
  expect(run("acquire", "{third}", ["-OwnerPid", String(process.pid)]).code).toBe(2);
  expect(run("acquire", "{third}", ["-OwnerPid", String(process.pid), "-Resume"]).code).toBe(2);
  expect(JSON.parse(readFileSync(lock, "utf8")).what).toBe("a backup");
});

test("R02: the older version's host program is kept before it is replaced, and put back exactly", () => {
  const program = path.join(dir, "cli.mjs");
  writeFileSync(program, "the older program");
  expect(run("keep-file", "{t}", ["-File", program]).code).toBe(4); // not without the lock
  expect(run("acquire", "{t}").code).toBe(0);
  expect(run("restore-file", "{t}", ["-File", program]).code).toBe(10); // nothing kept yet
  expect(run("keep-file", "{t}", ["-File", program]).code).toBe(0);
  writeFileSync(program, "the newer program");
  expect(run("keep-file", "{t}", ["-File", program]).code).toBe(0); // a second attempt does not replace the kept original
  expect(readFileSync(`${program}.before-update`, "utf8")).toBe("the older program");
  expect(run("restore-file", "{t}", ["-File", program]).code).toBe(0);
  expect(readFileSync(program, "utf8")).toBe("the older program");
  expect(existsSync(`${program}.before-update`)).toBe(false);
});

test("P02: the older version's uninstaller checks that it is part of an owned update, and changes nothing", () => {
  expect(run("verify", "{t}").code).toBe(4); // no lock at all
  expect(run("acquire", "{t}").code).toBe(0);
  expect(run("verify", "{t}").code).toBe(5); // owned, but the services are still running
  expect(run("stop", "{t}").code).toBe(0);
  expect(run("verify", "{other}").code).toBe(4); // someone else's update
  expect(run("verify", null).code).toBe(4); // "--updated" alone is not ownership
  const before = readFileSync(lock, "utf8");
  expect(run("verify", "{t}").code).toBe(0);
  expect(readFileSync(lock, "utf8")).toBe(before); // not released by the part
  expect(states()).toEqual(["stopped", "stopped", "stopped"]);
  // only the owner releases
  expect(run("release", "{other}").code).toBe(4);
  expect(existsSync(lock)).toBe(true);
  expect(run("release", "{t}").code).toBe(0);
  expect(existsSync(lock)).toBe(false);
  expect(run("release", "{t}").code).toBe(0); // nothing to release is not a failure
});

test("a host with no services installed (set-up never finished) can still be locked and updated", () => {
  for (const name of SERVICES) rmSync(service(name));
  expect(run("acquire", "{t}")).toEqual({ code: 0, said: "" });
  expect(JSON.parse(readFileSync(lock, "utf8")).wasRunning).toEqual([]);
  expect(run("stop", "{t}").code).toBe(0);
  expect(run("verify", "{t}").code).toBe(0);
  expect(run("recover", "{t}").code).toBe(0);
  expect(existsSync(lock)).toBe(false);
});

test("closing the launcher with none open, or with no program named, is not a failure", () => {
  expect(run("close-launcher", null).code).toBe(0);
  expect(run("close-launcher", null, ["-Launcher", path.join(dir, "Asset Management.exe")]).code).toBe(0);
});
