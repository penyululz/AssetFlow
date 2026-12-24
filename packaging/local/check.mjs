// Uses AssetFlow on Linux the way a person does: starts it with the command given, opens the address it prints, saves
// a record, makes reports and a backup, types stop, and starts it again to see that everything is still there.
//   node packaging/local/check.mjs <command> [arguments]
// With CHECK_PICTURE=<file.png> it also opens the page in Chrome and keeps a picture of it.
// Use it with an empty data folder only: it adds a site to the records.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error("Say which command starts AssetFlow.");
const SITE = "Linux check site";
let failed = 0;
const check = (what, ok, detail = "") => {
  console.log(`${ok ? "PASSED" : "FAILED"}  ${what}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Every address that something listens on, as Linux itself lists them. 0100007F is 127.0.0.1. */
const listening = () => new Set(["/proc/net/tcp", "/proc/net/tcp6"].flatMap((file) => {
  try {
    return readFileSync(file, "utf8").split("\n").slice(1).map((line) => line.trim().split(/\s+/)).filter((part) => part[3] === "0A").map((part) => part[1]);
  } catch {
    return [];
  }
}));

function start() {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  const said = [];
  const exited = new Promise((done) => child.on("exit", (code) => done(code)));
  const ready = new Promise((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error(`not ready after four minutes: ${said.slice(-8).join(" | ")}`)), 240_000);
    let rest = "";
    child.stdout.on("data", (chunk) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const line of lines) {
        said.push(line);
        if (line.startsWith("READY ")) { clearTimeout(limit); resolve(line.slice(6).trim()); }
      }
    });
    child.stderr.on("data", (chunk) => said.push(String(chunk).trim()));
    child.on("error", reject);
    void exited.then((code) => { clearTimeout(limit); reject(new Error(`it ended before it was ready (code ${code}): ${said.slice(-12).join(" | ")}`)); });
  });
  return ready.then((url) => ({ url, child, exited, said }));
}
const stop = async (app) => {
  app.child.stdin.write("stop\n");
  return Promise.race([app.exited, wait(60_000).then(() => "still running after a minute")]);
};
const send = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

try {
  const before = listening();
  const began = Date.now();
  let app = await start();
  check("it starts and prints its address", /^http:\/\/127\.0\.0\.1:\d+$/.test(app.url), `${app.url}, ${Math.round((Date.now() - began) / 1000)} s`);
  const added = [...listening()].filter((address) => !before.has(address));
  check("only this computer can reach it", added.length >= 2 && added.every((address) => address.startsWith("0100007F:")), added.join(" "));
  const home = await fetch(app.url);
  check("the first page opens", home.ok && (await home.text()).includes("Your first site"), `status ${home.status}`);

  if (process.env.CHECK_PICTURE) {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(app.url, { waitUntil: "networkidle" });
    check("a browser shows it without errors", errors.length === 0 && (await page.getByText("Your first site").count()) > 0, errors.join(" | "));
    await page.screenshot({ path: process.env.CHECK_PICTURE });
    await browser.close();
  }

  const saved = await send(`${app.url}/api/mutate`, { action: "lab.create", requestId: randomUUID(), payload: { name: SITE } });
  const site = (await saved.json()).lab?.id;
  check("a record is saved", saved.status === 200 && !!site, `status ${saved.status}`);
  for (const [format, mark] of [["xlsx", "PK"], ["pdf", "%PDF-"]]) {
    const report = await fetch(`${app.url}/api/reports/period/export?lab=${site}&from=2026-09-01&to=2026-09-30&format=${format}`);
    const bytes = Buffer.from(await report.arrayBuffer());
    check(`a report comes out as ${format}`, report.ok && bytes.subarray(0, mark.length).toString() === mark, `status ${report.status}, ${bytes.length} bytes`);
  }

  const asked = await send(`${app.url}/api/google`, { action: "backupNow" });
  let backups = {};
  for (const end = Date.now() + 180_000; Date.now() < end && !backups.lastLocalAt && !backups.lastError; await wait(2000))
    backups = (await (await fetch(`${app.url}/api/google`)).json()).backups ?? {};
  check("Back up now makes a backup", asked.ok && !!backups.lastLocalAt && !backups.lastError, backups.lastError ?? backups.lastLocalFolder ?? "nothing was made");

  const ended = await stop(app);
  check("typing stop ends it", ended === 0, `code ${ended}`);
  await wait(1000);
  check("and nothing keeps listening", [...listening()].filter((address) => !before.has(address)).length === 0);

  app = await start();
  const sites = (await (await fetch(`${app.url}/api/labs`)).json()).labs ?? [];
  check("opened again, the record is still there", sites.some((one) => one.name === SITE));
  await stop(app);
} catch (error) {
  check("the check ran to its end", false, error.message);
}
console.log(failed ? `\n${failed} FAILED` : "\nEverything passed.");
process.exit(failed ? 1 : 0);
