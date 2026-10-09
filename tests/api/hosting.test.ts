/**
 * A host, set up and run for real in a throwaway data folder, without Windows services.
 *
 * What this does and does not show. It really runs: the folder permissions code (with this test's own account
 * added, or it would lock itself out), DPAPI, initdb and PostgreSQL through pg_ctl, Caddy as the gateway's
 * child, mDNS advertising, backup and restore. It does NOT install services, change the firewall, run under
 * the service accounts, or take ownership as Administrators; and the application behind the proxy is a stand-in
 * here (the real one is exercised by scripts/host-smoke.ts).
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import dgram from "node:dgram";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ADMIN_ONLY, readAcl, restrictFolder, SID, type Grant } from "../../hosting/acl";
import { backup, maintenanceLock, restore, verifyBackup } from "../../hosting/backup";
import { folderPlan, init } from "../../hosting/cli";
import { paths, programs, readConfig, tidyHostName, validateConfig, writeConfig, type HostConfig } from "../../hosting/config";
import { APP_ROLE, databaseUrl, isRunning, OWNER_ROLE, startServer, stopServer } from "../../hosting/database";
import { runGateway, SERVICE_TYPE } from "../../hosting/discovery";
import { addressesOf, caddyfile, lanAddresses } from "../../hosting/proxy";
import { loadAdminSecrets, loadAppSecrets, loadSecrets } from "../../hosting/secrets";
import { firewallCommands, firewallRemoveCommands, parseServiceState, servicesToStart, serviceSpecs, winswXml, writeServiceFiles } from "../../hosting/services";

// Ports that were free a moment ago, asked of Windows, instead of fixed numbers that every run would share.
// They are not held until used: another program could take one in between, and the run would then fail at start-up.
const freePorts = async (count: number) => {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<net.Server>((resolve) => { const server = net.createServer(); server.listen(0, "127.0.0.1", () => resolve(server)); })));
  const ports = servers.map((server) => (server.address() as net.AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
};
const [databasePort, appPort, httpsPort, localPort] = (await freePorts(4)) as [number, number, number, number];
const PORTS = { database: databasePort, app: appPort, https: httpsPort, local: localPort };
const project = path.resolve(import.meta.dirname, "../..");
let dir: string;
let config: HostConfig;
let upstream: http.Server;
let me: Grant;
const seen: { host?: string; forwardedFor?: string; forwardedProto?: string }[] = [];

const get = (url: string, ca: Buffer, servername?: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = https.get(url, { ca, servername, headers: { "X-Forwarded-For": "6.6.6.6" } }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on("error", reject);
  });
const until = async <T>(check: () => Promise<T> | T, ms = 25_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
};
const sids = (folder: string) => readAcl(folder).rules.map((rule) => rule.sid).sort();
const testPermissions = () => ({ mode: "test" as const, extra: [me] });

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "am-host-"));
  process.env.AM_DATA_DIR = dir;
  process.env.AM_INSTALL_DIR = project;
  // This test's own account is added to every folder, or setting the real permissions would lock the test out.
  const sid = execFileSync("powershell.exe", ["-NoProfile", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], { encoding: "utf8" }).trim();
  me = { sid, right: "FullControl" };
  config = (await init({ name: "Lab Assets!", ports: PORTS, permissions: testPermissions() })).config;
  // Stands in for the application: the proxy forwards to whatever listens on the application's loopback port.
  upstream = http.createServer((request, response) => {
    seen.push({ host: request.headers.host, forwardedFor: String(request.headers["x-forwarded-for"]), forwardedProto: String(request.headers["x-forwarded-proto"]) });
    response.end("asset management upstream");
  });
  await new Promise<void>((resolve) => upstream.listen(PORTS.app, "127.0.0.1", resolve));
}, 240_000);
afterAll(async () => {
  upstream?.close();
  stopServer();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test("J03: a folder's permissions are replaced, children are reset, the result is verified, and links are refused", async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "am-acl-"));
  mkdirSync(path.join(folder, "inner"));
  writeFileSync(path.join(folder, "inner", "old.txt"), "x");
  // As a reused folder might be: an explicit grant to all Users on the folder and on a file inside it.
  execFileSync("icacls.exe", [folder, "/grant", "*S-1-5-32-545:(OI)(CI)M", "/Q"], { stdio: "ignore" });
  execFileSync("icacls.exe", [path.join(folder, "inner", "old.txt"), "/grant", "*S-1-1-0:F", "/Q"], { stdio: "ignore" });
  expect(sids(folder)).toContain(SID.users);

  restrictFolder(folder, [...ADMIN_ONLY, me], null);
  const now = readAcl(folder);
  expect(now.protected).toBe(true); // nothing is inherited from the parent
  expect(now.rules.map((rule) => rule.sid).sort()).toEqual([SID.system, SID.administrators, me.sid].sort()); // exactly these: the Users grant is gone
  const child = readAcl(path.join(folder, "inner", "old.txt"));
  expect(child.rules.every((rule) => rule.inherited)).toBe(true); // the file's own grant to Everyone is gone
  expect(child.rules.map((rule) => rule.sid)).not.toContain("S-1-1-0");

  // a folder that is a link to somewhere else is refused
  const link = `${folder}-link`;
  let linked = true;
  try {
    symlinkSync(folder, link, "junction");
  } catch {
    linked = false;
  }
  if (linked) {
    expect(() => restrictFolder(link, ADMIN_ONLY, null)).toThrow(/is a link/);
    rmSync(link, { recursive: true, force: true });
  }
  // a failure to set permissions is an error, not a warning
  expect(() => restrictFolder(path.join(folder, "does-not-exist"), ADMIN_ONLY, null)).toThrow(/could not be set/);
  rmSync(folder, { recursive: true, force: true });

  // the real mode, run without administrator rights, fails before a single secret is written
  const refused = mkdtempSync(path.join(os.tmpdir(), "am-refused-"));
  process.env.AM_DATA_DIR = refused;
  try {
    const elevated = (() => { try { execFileSync("net.exe", ["session"], { stdio: "ignore" }); return true; } catch { return false; } })();
    if (!elevated) {
      await expect(init({ ports: PORTS })).rejects.toThrow(/could not be set, so nothing protected was written/);
      expect(existsSync(paths(refused).adminSecrets)).toBe(false);
      expect(existsSync(paths(refused).appSecrets)).toBe(false);
    }
  } finally {
    process.env.AM_DATA_DIR = dir;
    rmSync(refused, { recursive: true, force: true });
  }

  // the host's own folders: secrets and backups are for administrators and the system (plus, here only, this test)
  expect(sids(paths().secretsDir)).toEqual([SID.system, SID.administrators, me.sid].sort());
  expect(sids(paths().backups)).toEqual([SID.system, SID.administrators, me.sid].sort());
  expect(sids(paths().pgdata)).toContain(SID.networkService);
  expect(sids(paths().pgdata)).not.toContain(SID.localService); // the application's account cannot read the database's files
  expect(sids(paths().configDir)).toContain(SID.localService);
  expect(sids(paths().publicDir)).toContain(SID.users);
  for (const { folder: part } of folderPlan()) expect(sids(part)).not.toContain("S-1-1-0");
  expect(readAcl(paths().services).rules.find((rule) => rule.sid === SID.localService)!.right).toContain("ReadAndExecute"); // may run, may not change
});

test("set-up makes a host of its own: validated settings, two protected credential files, a database nobody else shares", async () => {
  expect(readConfig()).toMatchObject({ name: "lab-assets", database: "asset_management", ports: PORTS, discovery: true });
  expect(tidyHostName("  ")).toBe("assets");
  expect(() => validateConfig({ ...config, ports: { ...PORTS, app: PORTS.https } })).toThrow(/two are the same/);
  expect(() => validateConfig({ ...config, database: "x; drop" })).toThrow(/database/);
  const secrets = loadSecrets();
  for (const file of [paths().adminSecrets, paths().appSecrets]) {
    const raw = readFileSync(file);
    for (const password of Object.values(secrets)) expect(raw.includes(Buffer.from(password))).toBe(false);
  }
  expect(new Set(Object.values(secrets)).size).toBe(3);
  // the application's file holds only the application's password; the administrative ones are elsewhere
  expect(Object.keys(loadAppSecrets())).toEqual(["appPassword"]);
  expect(Object.keys(loadAdminSecrets()).sort()).toEqual(["ownerPassword", "superPassword"]);
  expect(path.dirname(paths().adminSecrets)).not.toBe(path.dirname(paths().appSecrets));

  startServer(config);
  const app = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, config) });
  await app.connect();
  expect((await app.query("select count(*)::int as n from ref_options")).rows[0].n).toBeGreaterThan(50);
  await expect(app.query("create table sneaky (id int)")).rejects.toThrow();
  expect((await app.query("show listen_addresses")).rows[0].listen_addresses).toBe("127.0.0.1");
  await app.end();
  await expect(new pg.Client({ connectionString: databaseUrl(APP_ROLE, "wrong-password", config) }).connect()).rejects.toThrow();
});

test("J10: set-up run again changes nothing and does not stop a database that was already running", async () => {
  expect(startServer(config)).toBe(false); // already running: not ours
  expect(isRunning()).toBe(true);
  const secrets = loadSecrets();
  const again = await init({ ports: { https: 9999 }, permissions: testPermissions() });
  expect(again.created).toBe(false);
  expect(again.config).toEqual(config);
  expect(loadSecrets()).toEqual(secrets);
  expect(isRunning()).toBe(true); // still serving
  // and set-up refuses to run alongside a backup or restore
  const release = maintenanceLock(undefined, "a test");
  await expect(init({ permissions: testPermissions() })).rejects.toThrow(/Another maintenance task/);
  release();
}, 180_000);

test("J02: the proxy has no control port; its configuration exposes HTTPS only and follows the addresses it is given", () => {
  const text = caddyfile(config, ["192.168.1.20", "10.0.0.5"]);
  expect(text).toContain("\tadmin off\n");
  expect(text).not.toMatch(/admin 127|:2019/);
  expect(text).toContain(`https://localhost:${PORTS.local}, https://127.0.0.1:${PORTS.local} {\n\tbind 127.0.0.1`);
  expect(text).toContain(`https://lab-assets.local:${PORTS.https}`);
  expect(text).toContain(`https://192.168.1.20:${PORTS.https}, https://10.0.0.5:${PORTS.https}`);
  expect(text).toContain(`reverse_proxy 127.0.0.1:${PORTS.app}`);
  expect(text).toContain("skip_install_trust");
  expect(text).not.toMatch(/http:\/\//);
  expect(text).not.toContain(String(PORTS.database));
  expect(caddyfile(config, [])).toContain(`https://localhost:${PORTS.local}`);
  expect(addressesOf({ ...config, advertisedName: "lab-assets-2" }, []).named).toBe(`https://lab-assets-2.local:${PORTS.https}`);
  // when the computer's own name is the advertised name, the address is listed once
  const mine = os.hostname().toLowerCase();
  expect(caddyfile({ ...config, name: mine }, []).split(`https://${mine}:${PORTS.https}`).length - 1).toBe(1);
  expect(lanAddresses({ lo: [{ address: "127.0.0.1", family: "IPv4", internal: true } as never], wifi: [{ address: "192.168.1.9", family: "IPv4", internal: false } as never, { address: "fe80::1", family: "IPv6", internal: false } as never], apipa: [{ address: "169.254.3.4", family: "IPv4", internal: false } as never] })).toEqual(["192.168.1.9"]);
});

let current = ["127.0.0.1"];
test("HTTPS works through the gateway with the host's own authority; a change of network restarts the proxy and keeps the authority", async () => {
  const gateway = await runGateway(undefined, { intervalMs: 200, interfaces: () => current });
  try {
    const ca = await until(() => readFileSync(paths().rootCert));
    const local = `https://localhost:${PORTS.local}/`;
    expect(await until(() => get(local, ca))).toEqual({ status: 200, body: "asset management upstream" });
    await expect(get(local, Buffer.from(""))).rejects.toThrow(); // without the authority's certificate: refused
    expect(seen.at(-1)).toMatchObject({ host: `localhost:${PORTS.local}`, forwardedFor: "127.0.0.1", forwardedProto: "https" });
    expect((await until(() => get(`https://127.0.0.1:${PORTS.https}/`, ca, "lab-assets.local"))).status).toBe(200);
    // J02: nothing answers on Caddy's usual control port
    await expect(new Promise((resolve, reject) => net.connect(2019, "127.0.0.1").once("connect", resolve).once("error", reject))).rejects.toThrow();
    expect(gateway.status().proxy).toBe("running");

    const before = readFileSync(paths().rootCert, "utf8");
    current = ["127.0.0.1", "10.99.0.7"];
    const status = await until(() => {
      const read = JSON.parse(readFileSync(paths().status, "utf8"));
      if (read.lan.join() !== current.join()) throw new Error("status not written yet");
      return read;
    });
    expect(status.addresses.byAddress).toContain(`https://10.99.0.7:${PORTS.https}`);
    expect(readFileSync(paths().caddyfile, "utf8")).toContain(`https://10.99.0.7:${PORTS.https}`);
    expect((await until(() => get(local, ca))).status).toBe(200); // the restarted proxy serves again
    expect(readFileSync(paths().rootCert, "utf8")).toBe(before); // and it is the same authority
    // any program on this computer can find out where the host is, and get the PUBLIC certificate
    expect(JSON.parse(readFileSync(paths().publicInfo, "utf8")).addresses.local).toBe(`https://localhost:${PORTS.local}`);
    expect(readFileSync(paths().publicCert, "utf8")).toBe(before);
  } finally {
    await gateway.stop();
  }
  await expect(get(`https://localhost:${PORTS.local}/`, readFileSync(paths().rootCert))).rejects.toThrow(); // stopping the gateway stops its proxy
}, 150_000);

/** Asks the local network who offers the service, as a connection tool would. Returns what was heard, or "". */
async function ask(mustContain: string): Promise<string> {
  const question = Buffer.concat([
    Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
    ...`_${SERVICE_TYPE}._tcp.local`.split(".").map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
    Buffer.from([0, 0, 12, 0, 1]),
  ]);
  const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
  const heard = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve(""), 6000);
    socket.on("message", (message) => {
      const text = message.toString("latin1");
      if (text.includes(mustContain)) {
        clearTimeout(timer);
        resolve(text);
      }
    });
    socket.bind(5353, () => {
      try {
        socket.addMembership("224.0.0.251");
      } catch {
        // no multicast on this machine
      }
      socket.send(question, 5353, "224.0.0.251");
    });
  });
  socket.close();
  return heard;
}

test("discovery, J09 and collisions: the name the network actually gave is the one recorded, certified and shown", async () => {
  // J09: a collision name left over from an earlier run, on a network where the original name is now free.
  writeConfig({ ...config, advertisedName: "lab-assets-2" });
  const first = await runGateway(undefined, { intervalMs: 60_000, proxy: false });
  try {
    if (!first.status().advertised) return void console.warn(`NOT VERIFIED: discovery could not advertise on this machine: ${first.status().note}`);
    expect(first.status().advertisedName).toBe("lab-assets"); // read back after advertising, not kept from last time
    expect(readConfig()!.advertisedName).toBe("lab-assets");
    expect(readFileSync(paths().caddyfile, "utf8")).toContain(`https://lab-assets.local:${PORTS.https}`);
    expect(readFileSync(paths().caddyfile, "utf8")).not.toContain("lab-assets-2.local");
    const heard = await ask("Asset Management (lab-assets)");
    if (!heard) console.warn("NOT VERIFIED: no mDNS answer was heard on this machine (multicast may be blocked).");
    else expect(heard).toContain("lab-assets");
  } finally {
    await first.stop();
  }

  // A collision: another program on the network already answers to lab-assets.local when this host starts.
  const other = spawn(programs().node, ["--input-type=module", "-e", `
    import { getResponder } from "@homebridge/ciao";
    const service = getResponder().createService({ name: "Someone else", type: "http", port: 9, hostname: "lab-assets" });
    await service.advertise();
    console.log("READY " + service.getHostname());
    setInterval(() => undefined, 1000);
  `], { cwd: project, stdio: ["ignore", "pipe", "ignore"] });
  try {
    const ready = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve(""), 20_000);
      other.stdout.on("data", (chunk) => String(chunk).includes("READY") && (clearTimeout(timer), resolve(String(chunk))));
    });
    if (!ready.includes("lab-assets")) return void console.warn("NOT VERIFIED: a second advertiser could not be started, so the collision case was not exercised.");
    const second = await runGateway(undefined, { intervalMs: 60_000, proxy: false });
    try {
      const given = second.status().advertisedName;
      if (given === "lab-assets") return void console.warn("NOT VERIFIED: this machine did not report a name collision between two programs on itself, so the collision case was not exercised.");
      // The host was given another name: that name is recorded, said, and is the one with a certificate.
      expect(given).toMatch(/^lab-assets-.+/);
      expect(second.status().note).toContain("already called lab-assets.local");
      expect(second.status().addresses.named).toBe(`https://${given}.local:${PORTS.https}`);
      expect(readFileSync(paths().caddyfile, "utf8")).toContain(`https://${given}.local:${PORTS.https}`);
      expect(readConfig()!.name).toBe("lab-assets"); // the name asked for is kept, to go back to when it is free
      // and the proxy accepts a configuration with that name in it
      execFileSync(programs().caddy, ["validate", "--config", paths().caddyfile, "--adapter", "caddyfile"], { stdio: "ignore" });
    } finally {
      await second.stop();
    }
  } finally {
    other.kill();
    writeConfig({ ...config, advertisedName: null });
  }
}, 120_000);

test("J04 and J05: services run as non-administrator accounts, only what has been built, restart, and roll their logs", () => {
  const specs = serviceSpecs(config);
  expect(specs.map((spec) => [spec.id, spec.account])).toEqual([["AssetManagementDatabase", "NetworkService"], ["AssetManagementApp", "LocalService"], ["AssetManagementGateway", "LocalService"]]);
  expect(specs[0]!.args.join(" ")).toContain("listen_addresses=127.0.0.1");
  expect(specs[1]!.dependsOn).toEqual(["AssetManagementDatabase"]);
  expect(specs[1]!.args[0]).toBe(programs().hostCli);
  for (const spec of specs) {
    const text = winswXml(spec, paths().logs);
    expect(text).toContain(`<domain>NT AUTHORITY</domain>\n    <user>${spec.account}</user>`); // never the system account
    expect(text).toContain("<startmode>Automatic</startmode>");
    expect(text).toContain('<onfailure action="restart" delay="10 sec" />');
    expect(text).toContain('<log mode="roll-by-size">');
  }
  // an installation without the built host program gets no services
  process.env.AM_INSTALL_DIR = mkdtempSync(path.join(os.tmpdir(), "am-empty-"));
  try {
    expect(() => writeServiceFiles(config)).toThrow(/has not been built/);
  } finally {
    rmSync(process.env.AM_INSTALL_DIR, { recursive: true, force: true });
    process.env.AM_INSTALL_DIR = project;
  }
  const rules = firewallCommands(config);
  expect(rules[0]).toContain(`-Protocol TCP -LocalPort ${PORTS.https} -Profile Any`); // whatever Windows calls the network
  expect(rules[1]).toContain("-Protocol UDP -LocalPort 5353");
  expect(rules.join(" ")).not.toContain(String(PORTS.database));
  expect(rules).toHaveLength(2); // HTTPS and discovery, nothing else
  expect(rules.join(" ")).not.toContain(String(PORTS.app));
  // Found on a real first installation: taking away a rule that is not there yet must not count as a failure,
  // or set-up stops before the rules are made and before the services are started.
  for (const remove of firewallRemoveCommands()) {
    const absent = remove.replace(/-DisplayName '[^']+'/, "-DisplayName 'Asset Management no such rule'");
    expect(absent).not.toBe(remove);
    expect(() => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", absent], { stdio: "pipe", windowsHide: true })).not.toThrow();
  }
  // A set-up that failed part-way leaves services that were never started. Running the installer again reports
  // "nothing was running": everything is started all the same, because set-up has never completed.
  expect(servicesToStart({ completedBefore: false, wasRunning: [] })).toEqual(["AssetManagementDatabase", "AssetManagementApp", "AssetManagementGateway"]);
  expect(servicesToStart({ completedBefore: true, wasRunning: null })).toHaveLength(3);
  expect(servicesToStart({ completedBefore: true, wasRunning: ["AssetManagementDatabase"] })).toEqual(["AssetManagementDatabase"]); // stopped on purpose stays stopped
  expect(servicesToStart({ completedBefore: true, wasRunning: [] })).toEqual([]);
  // R01: after a failure, what was written down as meant to be running decides, not what is running now
  expect(servicesToStart({ completedBefore: true, wasRunning: ["AssetManagementDatabase"], repair: ["AssetManagementDatabase", "AssetManagementGateway"] })).toEqual(["AssetManagementDatabase", "AssetManagementGateway"]);
  expect(servicesToStart({ completedBefore: true, wasRunning: null, repair: ["AssetManagementDatabase"] })).toEqual(["AssetManagementDatabase"]); // stopped on purpose stays stopped through a repair
  expect(servicesToStart({ completedBefore: false, wasRunning: [], repair: [] })).toHaveLength(3); // never completed: everything
  if (!existsSync(programs().hostCli)) return void console.warn("NOT VERIFIED here: service files were not written because the host bundle is not built in this folder (npm run build:host).");
  const written = writeServiceFiles(config);
  const secrets = loadSecrets();
  for (const spec of specs) {
    const xml = readFileSync(path.join(paths().services, `${spec.id}.xml`), "utf8");
    for (const password of Object.values(secrets)) expect(xml).not.toContain(password);
  }
  expect(written.install).toHaveLength(3);
  expect(written.stop[0]![0]).toContain("AssetManagementGateway"); // stopped in the reverse order
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("J07 and J08: a backup always goes into a new folder, lists every file with its hash, and a changed file is caught", async () => {
  const secrets = loadSecrets();
  startServer(config);
  const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
  await owner.connect();
  await owner.query("insert into labs (number, code, name) values (1, 'BK1', 'Backup Lab')");
  const user = (await owner.query("insert into users (name, login, password_hash, role) values ('Backup Admin', 'backup@host.test', 'x', 'administrator') returning id")).rows[0].id;
  const photo = "photo bytes";
  await owner.query("insert into files (sha256, name, mime, size, purpose, created_by) values ($1, 'evidence.png', 'image/png', $2, 'assessment', $3)", [sha(photo), photo.length, user]);
  await owner.end();
  mkdirSync(path.join(paths().files, sha(photo).slice(0, 2)), { recursive: true });
  writeFileSync(path.join(paths().files, sha(photo).slice(0, 2), sha(photo)), photo);

  const first = await backup(config, secrets);
  const second = await backup(config, secrets); // at once: the same second
  expect(second.folder).not.toBe(first.folder);
  expect(first.manifest.files.entries).toEqual([{ path: `${sha(photo).slice(0, 2)}/${sha(photo)}`, bytes: photo.length, sha256: sha(photo) }]);
  expect(first.manifest.migrations).toBeGreaterThan(20);
  expect(readdirSync(paths().backups).some((name) => name.endsWith(".partial"))).toBe(false); // nothing half-made is left
  expect(readFileSync(path.join(first.folder, "database.dump")).includes(Buffer.from(secrets.appPassword))).toBe(false);

  // an existing backup is never written into: the same target is refused and the first backup is untouched
  const before = readFileSync(path.join(first.folder, "manifest.json"), "utf8");
  await expect(backup(config, secrets, undefined, first.folder)).rejects.toThrow(/already exists/);
  expect(readFileSync(path.join(first.folder, "manifest.json"), "utf8")).toBe(before);
  await verifyBackup(first.folder);
  // two at the same moment: one is told another is running; neither mixes with the other
  const both = await Promise.allSettled([backup(config, secrets), backup(config, secrets)]);
  expect(both.some((result) => result.status === "fulfilled")).toBe(true);
  for (const result of both) if (result.status === "rejected") expect(String(result.reason)).toContain("Another maintenance task");

  // J08: a file replaced by other bytes of the SAME length is caught; so is an extra file, and a path that leaves the backup
  const copy = mkdtempSync(path.join(os.tmpdir(), "am-copy-"));
  cpSync(first.folder, copy, { recursive: true });
  const stored = path.join(copy, "files", sha(photo).slice(0, 2), sha(photo));
  writeFileSync(stored, "PHOTO BYTES");
  await expect(verifyBackup(copy)).rejects.toThrow(/missing or damaged/);
  writeFileSync(stored, photo);
  writeFileSync(path.join(copy, "files", "extra.bin"), "x");
  await expect(verifyBackup(copy)).rejects.toThrow(/does not list/);
  rmSync(path.join(copy, "files", "extra.bin"));
  const manifest = JSON.parse(readFileSync(path.join(copy, "manifest.json"), "utf8"));
  writeFileSync(path.join(copy, "manifest.json"), JSON.stringify({ ...manifest, files: { ...manifest.files, entries: [{ ...manifest.files.entries[0], path: "../../outside" }] } }));
  await expect(verifyBackup(copy)).rejects.toThrow(/outside the backup/);
  writeFileSync(path.join(copy, "manifest.json"), JSON.stringify({ madeAt: "x", database: "y", dump: manifest.dump, files: { count: 1, bytes: 11 } }));
  await expect(verifyBackup(copy)).rejects.toThrow(/earlier version/);
  rmSync(copy, { recursive: true, force: true });
}, 180_000);

test("J01 and J06: restore never touches a host that has a database, and a restore that fails leaves nothing behind", async () => {
  const secrets = loadSecrets();
  const good = (await backup(config, secrets)).folder;
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  const databases = async () => (await admin.query("select datname from pg_database where datname like '%host%' or datname like 'asset%' order by 1")).rows.map((row) => row.datname);
  const labs = async () => {
    const check = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, config) });
    await check.connect();
    const found = (await check.query("select count(*)::int as n from labs")).rows[0].n;
    await check.end();
    return found;
  };

  // J01: this host has a database. It is not inspected for "emptiness" and never dropped: the restore is refused.
  await expect(restore(good, config, secrets)).rejects.toThrow(/already has a database/);
  expect(await labs()).toBe(1);
  // even when the database's tables are not what is expected (the old check would have read that as "empty")
  await admin.query("create database broken_host owner labreport_owner");
  await expect(restore(good, { ...config, database: "broken_host" }, secrets)).rejects.toThrow(/already has a database/);
  expect(await databases()).toContain("broken_host");
  await admin.query("drop database broken_host");

  // A new host: no database of that name, no uploaded files.
  const fresh = { ...config, database: "restored_host" };
  const freshRoot = mkdtempSync(path.join(os.tmpdir(), "am-restore-"));
  // J06: the restore fails after the database part (here, on purpose). Nothing is published and nothing is left.
  await expect(restore(good, fresh, secrets, freshRoot, { afterDatabase: () => { throw new Error("the disk filled up"); } })).rejects.toThrow(/disk filled up/);
  expect(await databases()).toEqual(["asset_management"]); // neither the real name nor the staging name exists
  expect(existsSync(path.join(freshRoot, "files"))).toBe(false);
  expect(readdirSync(freshRoot).filter((name) => name.startsWith("files.restoring"))).toEqual([]);
  expect(existsSync(paths(freshRoot).lock)).toBe(false); // and the lock was released

  // a backup whose database refers to a file that is not in it is not complete, and is not restored
  const incomplete = mkdtempSync(path.join(os.tmpdir(), "am-incomplete-"));
  cpSync(good, incomplete, { recursive: true });
  rmSync(path.join(incomplete, "files"), { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(incomplete, "manifest.json"), "utf8"));
  writeFileSync(path.join(incomplete, "manifest.json"), JSON.stringify({ ...manifest, files: { count: 0, bytes: 0, entries: [] } }));
  await expect(restore(incomplete, fresh, secrets, freshRoot)).rejects.toThrow(/refers to an uploaded file that is not in the backup/);
  expect(await databases()).toEqual(["asset_management"]);
  rmSync(incomplete, { recursive: true, force: true });

  // The whole backup, into the new host: database and files arrive together.
  const restored = await restore(good, fresh, secrets, freshRoot);
  expect(restored.files.count).toBe(1);
  const check = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, fresh) });
  await check.connect();
  expect((await check.query("select name from labs where code = 'BK1'")).rows[0].name).toBe("Backup Lab");
  await expect(check.query("create table sneaky (id int)")).rejects.toThrow(); // the application's role is still limited
  await check.end();
  const file = restored.files.entries[0]!;
  expect(readFileSync(path.join(freshRoot, "files", ...file.path.split("/")), "utf8")).toBe("photo bytes");
  // and a second restore into it is refused: it now has a database
  await expect(restore(good, fresh, secrets, freshRoot)).rejects.toThrow(/already has a database/);
  await admin.query("drop database restored_host with (force)"); // the test's own throwaway database
  await admin.end();
  rmSync(freshRoot, { recursive: true, force: true });
}, 240_000);

test("L03: setting the data folder's own permissions does not reach into its protected parts", () => {
  const top = mkdtempSync(path.join(os.tmpdir(), "am-top-"));
  const inner = path.join(top, "secrets");
  mkdirSync(inner);
  writeFileSync(path.join(inner, "admin.bin"), "sealed");
  restrictFolder(inner, [...ADMIN_ONLY, me], null); // the protected part, as an earlier set-up left it
  // The top is given wider readers (as the real data folder is: both service accounts may pass through it).
  restrictFolder(top, [...ADMIN_ONLY, me, { sid: SID.localService, right: "ReadAndExecute" }, { sid: SID.networkService, right: "ReadAndExecute" }], null, false);
  // Neither the protected folder nor the file in it picked up the service accounts, even for a moment's worth of state.
  expect(sids(inner)).toEqual([SID.system, SID.administrators, me.sid].sort());
  const file = readAcl(path.join(inner, "admin.bin"));
  expect(file.rules.map((rule) => rule.sid)).not.toContain(SID.localService);
  expect(file.rules.map((rule) => rule.sid)).not.toContain(SID.networkService);
  expect(readAcl(top).owner).toMatch(/^S-1-/); // ownership is now read back as well
  rmSync(top, { recursive: true, force: true });
});

test("L05: a maintenance lock that is already there is never taken over, whoever it says made it", async () => {
  const secrets = loadSecrets();
  // Left behind by a task that was killed: it names a process that no longer exists.
  writeFileSync(paths().lock, JSON.stringify({ pid: 999999, what: "a backup", since: "2026-01-01T00:00:00Z" }));
  await expect(backup(config, secrets)).rejects.toThrow(/Another maintenance task is running.*a backup.*delete .*maintenance\.lock/s);
  expect(() => maintenanceLock(undefined, "a test")).toThrow(/Another maintenance task/);
  expect(JSON.parse(readFileSync(paths().lock, "utf8")).pid).toBe(999999); // untouched
  rmSync(paths().lock); // a person, having checked that nothing is running
  const release = maintenanceLock(undefined, "a test");
  release();
  expect(existsSync(paths().lock)).toBe(false);
  expect(paths().lock.startsWith(paths().secretsDir)).toBe(true); // where no service account can write
  // N04: a lock taken by the installer is adopted only by the step that was given its token
  writeFileSync(paths().lock, JSON.stringify({ what: "an update by the installer", token: "installer-12345" }));
  expect(() => maintenanceLock(undefined, "set-up", "installer-99999")).toThrow(/not the one this update was given/);
  expect(() => maintenanceLock(undefined, "a backup")).toThrow(/Another maintenance task/);
  const adopted = maintenanceLock(undefined, "an update of the host", "installer-12345");
  expect(existsSync(paths().lock)).toBe(true);
  adopted();
  expect(existsSync(paths().lock)).toBe(true); // P03: lent, not given. Its creator removes it when its own work is over.
  rmSync(paths().lock);
  expect(() => maintenanceLock(undefined, "set-up", "installer-12345")).toThrow(/not the one this update was given/); // no file: nothing to adopt
});

test("L04: a backup or restore removes only what it created itself", async () => {
  const secrets = loadSecrets();
  startServer(config);
  // Someone else's half-made backup is at the place a new backup would use while it is being written.
  const target = path.join(dir, "elsewhere", "my-backup");
  mkdirSync(`${target}.partial`, { recursive: true });
  writeFileSync(path.join(`${target}.partial`, "theirs.txt"), "not ours");
  await expect(backup(config, secrets, undefined, target)).rejects.toThrow();
  expect(readFileSync(path.join(`${target}.partial`, "theirs.txt"), "utf8")).toBe("not ours"); // still there
  expect(existsSync(target)).toBe(false);

  // Things that merely look like staging pieces, from before: a database and a folder with the old fixed names.
  const good = (await backup(config, secrets)).folder;
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  await admin.query("create database stage_host_restoring owner labreport_owner");
  const freshRoot = mkdtempSync(path.join(os.tmpdir(), "am-stage-"));
  mkdirSync(path.join(freshRoot, "files.restoring"));
  writeFileSync(path.join(freshRoot, "files.restoring", "keep.bin"), "keep");
  const fresh = { ...config, database: "stage_host" };
  // a restore that is refused part-way, and one that is refused at once for a bad backup
  await expect(restore(good, fresh, secrets, freshRoot, { afterDatabase: () => { throw new Error("stopped on purpose"); } })).rejects.toThrow(/stopped on purpose/);
  await expect(restore(path.join(dir, "no-such-backup"), fresh, secrets, freshRoot)).rejects.toThrow(/not a backup/);
  const left = (await admin.query("select datname from pg_database where datname like 'stage_host%' order by 1")).rows.map((row) => row.datname);
  expect(left).toEqual(["stage_host_restoring"]); // theirs is untouched; ours (a unique name) is gone
  expect(readFileSync(path.join(freshRoot, "files.restoring", "keep.bin"), "utf8")).toBe("keep");
  expect(readdirSync(freshRoot).filter((name) => name.startsWith("files.restoring-"))).toEqual([]);
  await admin.query("drop database stage_host_restoring"); // the test's own
  await admin.end();
  rmSync(freshRoot, { recursive: true, force: true });
}, 240_000);

test("L02: a brand-new host set up to receive a backup has the roles the restore needs, and takes the backup", async () => {
  const secrets = loadSecrets();
  startServer(config);
  const good = (await backup(config, secrets)).folder;
  stopServer();
  // A second, separate host: its own folder, its own cluster, its own passwords.
  const second = mkdtempSync(path.join(os.tmpdir(), "am-second-"));
  process.env.AM_DATA_DIR = second;
  try {
    const made = await init({ name: "second-host", ports: { database: 54431, app: 3231, https: 8663, local: 8664 }, forRestore: true, permissions: testPermissions() });
    expect(made.created).toBe(true);
    const theirs = loadSecrets();
    expect(theirs.ownerPassword).not.toBe(secrets.ownerPassword);
    startServer(made.config);
    try {
      const admin = new pg.Client({ connectionString: databaseUrl("postgres", theirs.superPassword, made.config, "postgres") });
      await admin.connect();
      expect((await admin.query("select rolname from pg_roles where rolname like 'labreport_%' order by 1")).rows.map((row) => row.rolname)).toEqual(["labreport_app", "labreport_owner"]);
      expect((await admin.query("select count(*)::int as n from pg_database where datname = $1", [made.config.database])).rows[0].n).toBe(0); // no database yet: the restore makes it
      await admin.end();
      const restored = await restore(good, made.config, theirs);
      expect(restored.files.count).toBe(1);
      const app = new pg.Client({ connectionString: databaseUrl(APP_ROLE, theirs.appPassword, made.config) });
      await app.connect();
      expect((await app.query("select name from labs where code = 'BK1'")).rows[0].name).toBe("Backup Lab");
      await app.end();
      // and ordinary set-up afterwards brings it up to date without complaint
      expect((await init({ permissions: testPermissions() })).created).toBe(false);
    } finally {
      stopServer();
    }
  } finally {
    process.env.AM_DATA_DIR = dir;
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(second, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}, 300_000);

test("L06: what Windows says about a service is read as one of four states, and anything unclear is not 'stopped'", () => {
  expect(parseServiceState("[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\n\nThe specified service does not exist as an installed service.", 1060)).toBe("absent");
  // an EXISTING stopped service whose last exit code happens to be 1060 is stopped, not absent
  expect(parseServiceState("        STATE              : 1  STOPPED\n        WIN32_EXIT_CODE    : 1066  (0x42a)\n        SERVICE_EXIT_CODE  : 1060  (0x424)", 0)).toBe("stopped");
  expect(parseServiceState("SERVICE_NAME: X\n        TYPE               : 10  WIN32_OWN_PROCESS\n        STATE              : 4  RUNNING", 0)).toBe("running");
  expect(parseServiceState("        STATE              : 1  STOPPED", 0)).toBe("stopped");
  expect(parseServiceState("        STATE              : 3  STOP_PENDING", 0)).toBe("changing");
  expect(parseServiceState("", 5)).toBe("changing"); // access denied, or anything else: not known to be stopped
});