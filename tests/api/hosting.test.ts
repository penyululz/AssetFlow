/**
 * A host, set up and run for real in a throwaway data folder, without Windows services:
 * its own database and passwords, HTTPS through the proxy with the private authority, what happens when the
 * network changes, discovery, and backup and restore. Nothing outside the temporary folder is touched.
 */
import { spawn, type ChildProcess } from "node:child_process";
import dgram from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { backup, restore, verifyBackup } from "../../hosting/backup";
import { init } from "../../hosting/cli";
import { paths, programs, readConfig, tidyHostName, type HostConfig } from "../../hosting/config";
import { APP_ROLE, databaseUrl, OWNER_ROLE, startServer, stopServer } from "../../hosting/database";
import { runDiscovery, SERVICE_TYPE } from "../../hosting/discovery";
import { addressesOf, caddyfile, lanAddresses } from "../../hosting/proxy";
import { loadSecrets } from "../../hosting/secrets";
import { firewallCommand, serviceSpecs, winswXml, writeServiceFiles } from "../../hosting/services";

const PORTS = { database: 54411, app: 3211, https: 8643, local: 8644, proxyAdmin: 2119 };
let dir: string;
let config: HostConfig;
let upstream: http.Server;
let proxy: ChildProcess | null = null;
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
const until = async <T>(check: () => Promise<T> | T, ms = 20_000): Promise<T> => {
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

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "am-host-"));
  process.env.AM_DATA_DIR = dir;
  process.env.AM_INSTALL_DIR = path.resolve(import.meta.dirname, "../..");
  // acl: false, because this folder must stay readable by the test; the real set-up restricts it.
  config = (await init({ name: "Lab Assets!", acl: false, ports: PORTS })).config;
  // Stands in for the application: the proxy forwards to whatever listens on the application's loopback port.
  upstream = http.createServer((request, response) => {
    seen.push({ host: request.headers.host, forwardedFor: String(request.headers["x-forwarded-for"]), forwardedProto: String(request.headers["x-forwarded-proto"]) });
    response.end("asset management upstream");
  });
  await new Promise<void>((resolve) => upstream.listen(PORTS.app, "127.0.0.1", resolve));
}, 180_000);
afterAll(async () => {
  proxy?.kill();
  upstream?.close();
  stopServer();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test("set-up makes a host of its own: settings, protected credentials, a database nobody else shares", async () => {
  expect(readConfig()).toMatchObject({ name: "lab-assets", database: "asset_management", ports: PORTS, discovery: true });
  expect(tidyHostName("  ")).toBe("assets");
  // the credentials file is not readable as text and holds none of the passwords in the clear
  const secrets = loadSecrets();
  const raw = readFileSync(paths().secrets);
  for (const password of Object.values(secrets)) {
    expect(password.length).toBeGreaterThanOrEqual(32);
    expect(raw.includes(Buffer.from(password))).toBe(false);
  }
  expect(new Set(Object.values(secrets)).size).toBe(3);
  expect(readFileSync(paths().config, "utf8")).not.toContain(secrets.appPassword);

  // running set-up again changes nothing: same passwords, same host identity
  const again = await init({ acl: false, ports: { https: 9999 } });
  expect(again.created).toBe(false);
  expect(again.config).toEqual(config);
  expect(loadSecrets()).toEqual(secrets);

  startServer(config);
  // the application's role can use the data but cannot change the schema; the server listens on this computer only
  const app = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, config) });
  await app.connect();
  expect((await app.query("select count(*)::int as n from ref_options")).rows[0].n).toBeGreaterThan(50);
  await expect(app.query("create table sneaky (id int)")).rejects.toThrow();
  expect((await app.query("show listen_addresses")).rows[0].listen_addresses).toBe("127.0.0.1");
  await app.end();
  await expect(new pg.Client({ connectionString: databaseUrl(APP_ROLE, "wrong-password", config) }).connect()).rejects.toThrow();
});

test("the proxy configuration exposes HTTPS only, keeps a fixed local address, and follows the addresses it is given", () => {
  const text = caddyfile(config, ["192.168.1.20", "10.0.0.5"]);
  expect(text).toContain(`https://localhost:${PORTS.local}, https://127.0.0.1:${PORTS.local} {\n\tbind 127.0.0.1`);
  expect(text).toContain(`https://lab-assets.local:${PORTS.https}`);
  expect(text).toContain(`https://192.168.1.20:${PORTS.https}, https://10.0.0.5:${PORTS.https}`);
  expect(text).toContain(`reverse_proxy 127.0.0.1:${PORTS.app}`);
  expect(text).toContain("skip_install_trust");
  expect(text).toContain(`admin 127.0.0.1:${PORTS.proxyAdmin}`);
  expect(text).not.toMatch(/http:\/\//); // nothing is served without TLS
  expect(text).not.toContain(String(PORTS.database)); // the database is never proxied
  // with no network, the local address is still served
  expect(caddyfile(config, [])).toContain(`https://localhost:${PORTS.local}`);
  // a name given by the network after a collision replaces the requested one
  expect(addressesOf({ ...config, advertisedName: "lab-assets-2" }, []).named).toBe(`https://lab-assets-2.local:${PORTS.https}`);
  expect(lanAddresses({ lo: [{ address: "127.0.0.1", family: "IPv4", internal: true } as never], wifi: [{ address: "192.168.1.9", family: "IPv4", internal: false } as never, { address: "fe80::1", family: "IPv6", internal: false } as never], apipa: [{ address: "169.254.3.4", family: "IPv4", internal: false } as never] })).toEqual(["192.168.1.9"]);
});

test("HTTPS works through the proxy with the host's own authority, and the authority survives a change of network", async () => {
  const controller = await runDiscovery(undefined, { intervalMs: 200, interfaces: () => current });
  proxy = spawn(programs().caddy, ["run", "--config", paths().caddyfile, "--adapter", "caddyfile"], { stdio: "ignore", windowsHide: true });
  const ca = await until(() => readFileSync(paths().rootCert));
  const local = `https://localhost:${PORTS.local}/`;
  const answer = await until(() => get(local, ca));
  expect(answer).toEqual({ status: 200, body: "asset management upstream" });
  // without the authority's certificate the connection is refused: trust is explicit, never assumed
  await expect(get(local, Buffer.from(""))).rejects.toThrow();
  // the application is told the real caller and that the request came over HTTPS; a forged header is not passed on
  expect(seen.at(-1)).toMatchObject({ host: `localhost:${PORTS.local}`, forwardedFor: "127.0.0.1", forwardedProto: "https" });
  // by the advertised name (resolved here by hand to this computer) the certificate is valid for that name
  expect((await until(() => get(`https://127.0.0.1:${PORTS.https}/`, ca, "lab-assets.local"))).status).toBe(200);

  // the network changes: a new address appears
  const before = readFileSync(paths().rootCert, "utf8");
  current = ["127.0.0.1"].concat("10.99.0.7");
  await until(() => {
    if (!readFileSync(paths().caddyfile, "utf8").includes(`https://10.99.0.7:${PORTS.https}`)) throw new Error("not rewritten yet");
  });
  const status = await until(() => {
    const read = JSON.parse(readFileSync(paths().status, "utf8"));
    if (read.lan.join() !== current.join()) throw new Error("status not written yet");
    return read;
  });
  expect(status.lan).toEqual(current);
  expect(status.addresses.byAddress).toContain(`https://10.99.0.7:${PORTS.https}`);
  // the proxy took the new configuration up without restarting, and it is still the same authority
  expect((await until(() => get(local, ca))).status).toBe(200);
  expect(readFileSync(paths().rootCert, "utf8")).toBe(before);
  await controller.stop();
}, 120_000);
let current = ["127.0.0.1"];

test("the host answers a discovery question on the local network", async () => {
  const controller = await runDiscovery(undefined, { intervalMs: 60_000 });
  try {
    if (!controller.status().advertised) return void console.warn(`Discovery could not advertise on this machine: ${controller.status().note}`);
    // Ask the local network, as a connection tool would: "who offers _assetmgmt._tcp?"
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
        if (text.includes("Asset Management (lab-assets)")) {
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
    if (!heard) return void console.warn("No mDNS answer was heard on this machine (multicast may be blocked). Not verified here.");
    expect(heard).toContain("lab-assets");
    expect(controller.status().addresses.named).toBe(`https://lab-assets.local:${PORTS.https}`);
  } finally {
    await controller.stop();
  }
}, 60_000);

test("the service descriptions run each program on this computer only, restart it, and roll its logs", () => {
  const specs = serviceSpecs(config);
  expect(specs.map((spec) => spec.id)).toEqual(["AssetManagementDatabase", "AssetManagementApp", "AssetManagementProxy", "AssetManagementDiscovery"]);
  expect(specs[0]!.args.join(" ")).toContain("listen_addresses=127.0.0.1");
  expect(specs[1]!.dependsOn).toEqual(["AssetManagementDatabase"]);
  const text = winswXml(specs[1]!, paths().logs);
  expect(text).toContain("<startmode>Automatic</startmode>");
  expect(text).toContain('<onfailure action="restart" delay="10 sec" />');
  expect(text).toContain('<log mode="roll-by-size">');
  expect(text).toContain(`<env name="AM_DATA_DIR" value="${dir.replace(/&/g, "&amp;")}" />`);
  // no password anywhere in what is written for the services
  const written = writeServiceFiles(config);
  const secrets = loadSecrets();
  for (const spec of specs) {
    const xml = readFileSync(path.join(paths().services, `${spec.id}.xml`), "utf8");
    for (const password of Object.values(secrets)) expect(xml).not.toContain(password);
  }
  expect(written.install).toHaveLength(8);
  expect(existsSync(written.files[0]!)).toBe(true);
  // the only port opened to the network is HTTPS
  expect(firewallCommand(config)).toContain(`-LocalPort ${PORTS.https} `);
  expect(firewallCommand(config)).not.toContain(String(PORTS.database));
});

test("a backup holds the database and the files, is checked before use, and is only restored into a host with no records", async () => {
  const secrets = loadSecrets();
  startServer(config);
  const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
  await owner.connect();
  await owner.query("insert into labs (number, code, name) values (1, 'BK1', 'Backup Lab')");
  await owner.end();
  writeFileSync(path.join(paths().files, "evidence.bin"), "photo bytes");

  const made = await backup(config, secrets);
  expect(made.manifest).toMatchObject({ database: "asset_management", files: { count: 1, bytes: 11 } });
  expect(made.manifest.migrations).toBeGreaterThan(20);
  expect(verifyBackup(made.folder).dump.sha256).toBe(made.manifest.dump.sha256);
  expect(readFileSync(path.join(made.folder, "database.dump")).includes(Buffer.from(secrets.appPassword))).toBe(false);

  // this host holds records, so the backup is not restored over it
  await expect(restore(made.folder, config, secrets)).rejects.toThrow(/already holds records/);
  // a damaged backup is refused before anything is touched
  const damaged = mkdtempSync(path.join(os.tmpdir(), "am-bad-"));
  writeFileSync(path.join(damaged, "manifest.json"), readFileSync(path.join(made.folder, "manifest.json")));
  writeFileSync(path.join(damaged, "database.dump"), "not the dump");
  expect(() => verifyBackup(damaged)).toThrow(/not the one that was backed up/);
  rmSync(damaged, { recursive: true, force: true });

  // a new, empty host (another database of the same cluster stands in for it) takes the backup whole
  const fresh = { ...config, database: "restored_host" };
  const restoredFiles = mkdtempSync(path.join(os.tmpdir(), "am-restore-"));
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  await admin.query("drop database if exists restored_host");
  await admin.end();
  process.env.AM_DATA_DIR = restoredFiles;
  try {
    await restore(made.folder, fresh, secrets, restoredFiles);
  } finally {
    process.env.AM_DATA_DIR = dir;
  }
  const check = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, fresh) });
  await check.connect();
  expect((await check.query("select name from labs where code = 'BK1'")).rows[0].name).toBe("Backup Lab");
  await expect(check.query("create table sneaky (id int)")).rejects.toThrow(); // the application's role is still limited after a restore
  await check.end();
  expect(readFileSync(path.join(restoredFiles, "files", "evidence.bin"), "utf8")).toBe("photo bytes");
  rmSync(restoredFiles, { recursive: true, force: true });
}, 180_000);
