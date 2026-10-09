/**
 * The installer's and uninstaller's handling of a host's services and maintenance lock
 * (desktop/build/update-coordinator.ps1), run as the installer runs it.
 *
 * Windows' own service command is replaced by a stand-in that keeps each service's state in a file, so no
 * real service is asked about, stopped or started. What is NOT covered here: the NSIS script that calls
 * these steps, real services and their accounts, and the older version's uninstaller as a real program.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const script = path.resolve(import.meta.dirname, "../../desktop/build/update-coordinator.ps1");
const SERVICES = ["AssetManagementDatabase", "AssetManagementApp", "AssetManagementGateway"];
let dir: string;
let lock: string;
let sc: string;

const standIn = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [verb, name] = process.argv.slice(2);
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
  expect(recover.said).toMatch(/could not start these again: AssetManagementGateway/);
  expect(states()).toEqual(["running", "running", "stopped"]);
  expect(readFileSync(path.join(dir, "config", "repair-required.txt"), "utf8")).toMatch(/AssetManagementGateway/);
  expect(existsSync(lock)).toBe(false);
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
