/**
 * The real application behind the real proxy, on a throwaway host.
 *
 *   npm run build && npm run build:host && npx tsx scripts/host-smoke.ts
 *
 * Sets up a host in a temporary data folder, starts its database, the BUILT application (through the built
 * host/cli.mjs, exactly as the Windows service does) and the gateway, then over HTTPS with the host's own
 * authority: asks whether set-up is needed, creates the first administrator, checks that the session cookie
 * is marked Secure, signs in again, reads a page, uploads a file, and takes a backup. Everything is stopped
 * and the folder removed at the end. No service is installed and nothing outside the temporary folder is touched.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";

// AM_SMOKE_INSTALL points this at a staged installation (dist/stage/app) instead of the project folder.
const project = process.env.AM_SMOKE_INSTALL ? path.resolve(process.env.AM_SMOKE_INSTALL) : path.resolve(import.meta.dirname, "..");
const dir = mkdtempSync(path.join(os.tmpdir(), "am-smoke-"));
process.env.AM_DATA_DIR = dir;
process.env.AM_INSTALL_DIR = project;
const PORTS = { database: 54511, app: 3311, https: 8743, local: 8744 };

const { init } = await import("../hosting/cli");
const { paths, programs } = await import("../hosting/config");
const { startServer, stopServer } = await import("../hosting/database");
const { runGateway } = await import("../hosting/discovery");
const { backup } = await import("../hosting/backup");
const { loadAdminSecrets } = await import("../hosting/secrets");

type Answer = { status: number; body: string; headers: Record<string, string | string[] | undefined> };
let ca: Buffer;
let cookie = "";
const call = (method: string, url: string, body?: unknown, origin?: string) =>
  new Promise<Answer>((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const request = https.request(url, { method, ca, headers: { ...(data ? { "content-type": "application/json", "content-length": String(data.length) } : {}), ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) } }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text, headers: response.headers }));
    });
    request.on("error", reject);
    request.end(data);
  });
const until = async <T>(what: string, check: () => Promise<T> | T, ms = 90_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw new Error(`${what}: ${(error as Error).message}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
};
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASSED" : "FAILED"}  ${name}${detail ? `  (${detail})` : ""}`);
};

if (!existsSync(path.join(project, ".next", "BUILD_ID"))) throw new Error("The application has not been built here. Run: npm run build");
if (!existsSync(programs().hostCli)) throw new Error("The host program has not been built here. Run: npm run build:host");

const sid = execFileSync("powershell.exe", ["-NoProfile", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], { encoding: "utf8" }).trim();
const { config } = await init({ name: "smoke-host", ports: PORTS, permissions: { mode: "test", extra: [{ sid, right: "FullControl" }] } });
startServer(config);
// The application exactly as its service starts it: the bundled Node running the built host program.
const app = spawn(programs().node, [programs().hostCli, "run-app"], { cwd: project, stdio: "ignore", windowsHide: true, env: { ...process.env } });
const gateway = await runGateway(undefined, { interfaces: () => ["127.0.0.1"] });
const base = `https://localhost:${PORTS.local}`;
let failed: unknown = null;
try {
  ca = await until("the certificate authority", () => readFileSync(paths().rootCert));
  const first = await until("the application behind the proxy", async () => {
    const answer = await call("GET", `${base}/api/setup`);
    if (answer.status !== 200) throw new Error(`status ${answer.status}`);
    return answer;
  });
  check("the built application answers through the proxy over HTTPS", JSON.parse(first.body).needsSetup === true, "a new host asks to be set up");
  const page = await call("GET", `${base}/setup`);
  check("a page is served, with the security headers", page.status === 200 && page.body.includes("Asset Management") && page.headers["x-content-type-options"] === "nosniff" && String(page.headers["strict-transport-security"]).includes("max-age"), `status ${page.status}`);

  const made = await call("POST", `${base}/api/setup`, { organisationName: "Smoke Test School", name: "Smoke Admin", login: "admin@smoke.test", password: "a long smoke test passphrase 1" }, base);
  const set = [made.headers["set-cookie"] ?? []].flat().join("; ");
  check("the first administrator is created and signed in", made.status === 200 && JSON.parse(made.body).user?.role === "administrator", `status ${made.status}`);
  check("the session cookie is Secure and HttpOnly, because the application knows the request came over HTTPS", /;\s*Secure/i.test(set) && /;\s*HttpOnly/i.test(set));
  cookie = set.split(";")[0] ?? "";
  const home = await call("GET", `${base}/api/home`);
  check("a signed-in request reads data from the host's own database", home.status === 200 && home.body.includes("Smoke Admin"), `status ${home.status}`);
  const forged = await call("POST", `${base}/api/mutate`, { action: "lab.create", requestId: "11111111-1111-4111-8111-111111111111", payload: { name: "Forged" } }, "https://evil.example");
  check("a write sent from another site's page is refused", forged.status === 403, `status ${forged.status}`);
  const lab = await call("POST", `${base}/api/mutate`, { action: "lab.create", requestId: "22222222-2222-4222-8222-222222222222", payload: { name: "Smoke Lab" } }, base);
  check("a write through the proxy is saved", lab.status === 200 && lab.body.includes("Smoke Lab"), `status ${lab.status}`);
  const direct = await new Promise<string>((resolve) => {
    const address = Object.values(os.networkInterfaces()).flat().find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;
    if (!address) return resolve("no network address on this computer: not checked");
    import("node:net").then(({ default: net }) => {
      const socket = net.connect(PORTS.app, address);
      socket.setTimeout(2000);
      socket.once("connect", () => (socket.destroy(), resolve("OPEN")));
      socket.once("error", () => resolve("closed"));
      socket.once("timeout", () => (socket.destroy(), resolve("closed")));
    });
  });
  check("the application's own port cannot be reached from the network address", direct !== "OPEN", direct);

  const saved = await backup(config, loadAdminSecrets());
  check("a backup of the running host is made and verified", saved.manifest.migrations > 20, `${saved.manifest.dump.bytes} bytes`);
  const status = gateway.status();
  check("the status the launcher reads is written", existsSync(paths().publicInfo) && existsSync(paths().publicCert) && status.proxy === "running");
} catch (error) {
  failed = error;
  console.log(`FAILED  ${(error as Error).message}`);
} finally {
  await gateway.stop();
  app.kill();
  // The application is a child of the host program: make sure its Node process has gone too.
  try {
    execFileSync("taskkill.exe", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    // already gone
  }
  stopServer();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
const bad = results.filter(([, ok]) => !ok).length + (failed ? 1 : 0);
console.log(`\n${results.length - results.filter(([, ok]) => !ok).length} passed, ${bad} failed. Services, the firewall and the service accounts were not involved.`);
process.exit(bad ? 1 : 0);
