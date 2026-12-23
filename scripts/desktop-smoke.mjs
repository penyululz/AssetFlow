/**
 * Launch the packaged window (or AM_DESKTOP_SOURCE=1 for the development runtime) with disposable records.
 *
 * The packaged program refuses Node's inspector, which is how a test drives the window's own code. There the page is
 * driven through the browser's debugging port, and the menu is checked in the source run only.
 */
import { _electron as electron, chromium, expect } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const install = process.env.AM_DESKTOP_INSTALL ?? path.join(root, "dist", "installer", "win-unpacked");
const source = process.env.AM_DESKTOP_SOURCE === "1";
const executable = source ? createRequire(import.meta.url)("../desktop/node_modules/electron") : path.join(install, "AssetFlow.exe");
const pgctl = source ? path.join(root, ".tools", "pgsql", "bin", "pg_ctl.exe") : path.join(install, "resources", "app", "runtime", "pgsql", "bin", "pg_ctl.exe");
const data = mkdtempSync(path.join(os.tmpdir(), "am-window-"));
const env = { ...process.env, AM_DATA_DIR: data, AM_BACKUPS_DIR: path.join(data,"backups"),
  APPDATA:path.join(data,"roaming"),LOCALAPPDATA:path.join(data,"local") };
delete env.ELECTRON_RUN_AS_NODE;
/** The packaged window, with the same three uses as Playwright's Electron handle: its pages, closing it, and its version. */
async function launchPackaged(args) {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  const child = spawn(executable, [...args, "--remote-debugging-port=" + port], { env, stdio: "ignore" });
  const ended = once(child, "exit");
  let browser;
  for (let i = 0; i < 120 && !browser && child.exitCode === null; i++) {
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined);
    if (!browser) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!browser) { child.kill(); throw new Error("The packaged window did not start."); }
  const windows = () => browser.contexts().flatMap((context) => context.pages());
  return {
    windows,
    version: async () => /Electron\/([\d.]+)/.exec(await windows()[0].evaluate(() => navigator.userAgent))?.[1] ?? "unknown",
    async close() {
      // Asks the window to close, as its X does. The program must then stop its database and end by itself.
      spawnSync("taskkill", ["/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
      const done = await Promise.race([ended.then(() => true), new Promise((resolve) => setTimeout(resolve, 30_000, false))]);
      if (!done) { child.kill(); throw new Error("Closing the window did not end the program."); }
    },
  };
}
let desktop;
try {
  const profile = "--user-data-dir="+path.join(data,"profile");
  desktop = !source ? await launchPackaged([profile]) : await electron.launch({ executablePath: executable, args: [path.join(root, "desktop"), profile], env, timeout: 180_000 });
  const runtimeVersion = source ? await desktop.evaluate(() => process.versions.electron) : await desktop.version();
  if (source) expect(runtimeVersion).toBe(JSON.parse(readFileSync(path.join(root, "desktop", "node_modules", "electron", "package.json"), "utf8")).version);
  console.log(`Testing ${source ? "source" : "packaged"} desktop on Electron ${runtimeVersion}.`);
  const deadline = Date.now() + 180_000;
  let page;
  while (Date.now() < deadline) {
    page = desktop.windows().find((window) => window.url().startsWith("http://127.0.0.1:"));
    if (page) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!page) throw new Error("The main window did not open.");
  await expect(page.getByRole("heading", { level: 1, name: "Your first site" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  const url = new URL(page.url()).origin;
  expect(new URL(url).hostname).toBe("127.0.0.1");
  if (source) {
  const commands=await desktop.evaluate(({Menu})=>Menu.getApplicationMenu()?.items.find(i=>i.label==="File")?.submenu?.items
    .filter(i=>i.enabled).map(i=>i.label));
  expect(commands).toEqual(expect.arrayContaining(["Test or restore a backup…","Unlock a Drive backup…","Backup history and schedule…","Close AssetFlow"]));
  console.log("PASSED File menu recovery and history commands are enabled.");
  }
  // There is no sign-in here. Community has no such page; the paid editions send it to the local workspace.
  if ((await page.goto(url+"/sign-in"))?.status() !== 404) await expect(page).toHaveURL(url+"/");
  for (const route of ["/setup", "/change-password", "/users"]) {
    const response = await page.goto(`${url}${route}`);
    if (response?.status() !== 404) throw new Error(`${route} answered ${response?.status()}; it should no longer exist.`);
  }
  await page.goto(`${url}/`);
  await expect(page.getByRole("heading", { level: 1, name: "Your first site" })).toBeVisible();
  await page.getByRole("button", { name: "Add first asset", exact: true }).click();
  await page.getByLabel("Site name").fill("Desktop Test Lab");
  await page.getByRole("button", { name: "Create site and continue" }).click();
  await page.getByLabel("Item name").fill("Test RAM module");
  const form=page.getByRole("dialog").filter({has:page.getByRole("button",{name:"Save asset",exact:true})});
  await form.getByLabel("Product group",{exact:true}).selectOption({label:"Parts and supplies"});
  await form.getByLabel("Category",{exact:true}).selectOption({label:"Computer components"});
  await form.getByRole("combobox",{name:"Product type",exact:true}).selectOption({label:"RAM module"});
  await form.getByRole("combobox",{name:"Place",exact:true}).selectOption({index:1});
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText("Saved Test RAM module", { timeout: 30_000 });
  await page.getByTestId("saved-note").getByRole("link",{name:"View in list"}).click();
  await expect(page).toHaveURL(/\/inventory/);
  await page.reload();
  await expect(page.getByTestId("inventory").locator("tbody tr",{hasText:"Test RAM module"})).toContainText("L1-E-001");
  if (process.env.AM_SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.AM_SMOKE_SCREENSHOT, fullPage: true });
  console.log(`PASSED ${source ? "source" : "packaged"} desktop: no-account startup, legacy page redirects, lab/item creation and saved records after reload.`);
  if (source) {
  await desktop.evaluate(({Menu})=>{
    const item=Menu.getApplicationMenu()?.items.find(i=>i.label==="File")?.submenu?.items.find(i=>i.label==="Backup history and schedule…");
    item.click();
  });
  await expect(page.getByTestId("settings-google")).toBeVisible({timeout:15000});
  console.log("PASSED File menu opens backup settings.");
  }
  await desktop.close();
  desktop = null;
  const status = spawnSync(pgctl, ["status", "-D", path.join(data, "pgdata")], { windowsHide: true, stdio: "ignore" });
  if (status.status === 0) throw new Error("Closing the window left the database running.");
  console.log("PASSED closing the desktop stops its database.");
} catch (error) {
  const log = path.join(data, "logs", "standalone.log");
  if (existsSync(log)) console.error(readFileSync(log, "utf8").slice(-6000));
  throw error;
} finally {
  if (desktop) await desktop.close().catch(() => undefined);
  spawnSync(pgctl, ["stop", "-D", path.join(data, "pgdata"), "-m", "fast", "-w"], { windowsHide: true, stdio: "ignore" });
  if (path.dirname(data) !== path.resolve(os.tmpdir()) || !path.basename(data).startsWith("am-window-")) throw new Error("Unsafe test cleanup folder.");
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
