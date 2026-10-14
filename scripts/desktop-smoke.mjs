/** Launch the packaged window (or AM_DESKTOP_SOURCE=1 for the development runtime) with disposable records. */
import { _electron as electron, expect } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const install = process.env.AM_DESKTOP_INSTALL ?? path.join(root, "dist", "installer", "win-unpacked");
const source = process.env.AM_DESKTOP_SOURCE === "1";
const executable = source ? createRequire(import.meta.url)("../desktop/node_modules/electron") : path.join(install, "AssetFlow.exe");
const pgctl = source ? path.join(root, ".tools", "pgsql", "bin", "pg_ctl.exe") : path.join(install, "resources", "app", "runtime", "pgsql", "bin", "pg_ctl.exe");
const data = mkdtempSync(path.join(os.tmpdir(), "am-window-"));
const env = { ...process.env, AM_DATA_DIR: data };
delete env.ELECTRON_RUN_AS_NODE;
let desktop;
try {
  desktop = await electron.launch({ executablePath: executable, args: source ? [path.join(root, "desktop")] : [], env, timeout: 180_000 });
  const runtimeVersion = await desktop.evaluate(() => process.versions.electron);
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
  await expect(page.getByRole("heading", { level: 1, name: "Your workspace" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  const url = new URL(page.url()).origin;
  for (const route of ["/sign-in", "/setup", "/change-password", "/users"]) {
    await page.goto(`${url}${route}`);
    await expect(page).toHaveURL(`${url}/`);
    await expect(page.getByRole("heading", { level: 1, name: "Your workspace" })).toBeVisible();
  }
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await page.getByLabel("Site name").fill("Desktop Test Lab");
  await page.getByRole("button", { name: "Create site and continue" }).click();
  await page.getByLabel("Item name").fill("Test Projector");
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText("Saved Test Projector", { timeout: 30_000 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Your workspace" })).toBeVisible();
  await expect(page.getByText("Test Projector", { exact: true }).first()).toBeVisible();
  if (process.env.AM_SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.AM_SMOKE_SCREENSHOT, fullPage: true });
  console.log(`PASSED ${source ? "source" : "packaged"} desktop: no-account startup, legacy page redirects, lab/item creation and saved records after reload.`);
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
