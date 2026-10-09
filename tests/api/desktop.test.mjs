/**
 * The launcher's two jobs that do not need a window: finding a host on the network, and checking that an
 * address really is the host a certificate belongs to. Run against a real gateway on a throwaway host.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { afterAll, beforeAll, expect, test } from "vitest";
import { discover, hostsFrom, parseMessage, question } from "../../desktop/lib/discover.mjs";
import { localHost } from "../../desktop/lib/host.mjs";
import { checkHost, issuedBy, readAuthority, validateChain } from "../../desktop/lib/trust.mjs";
import { init } from "../../hosting/cli";
import { paths } from "../../hosting/config";
import { stopServer } from "../../hosting/database";
import { runGateway } from "../../hosting/discovery";

const PORTS = { database: 54421, app: 3221, https: 8653, local: 8654 };
let dir;
let gateway;
let upstream;
const until = async (check, ms = 30_000) => {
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
  dir = mkdtempSync(path.join(os.tmpdir(), "am-desk-"));
  process.env.AM_DATA_DIR = dir;
  process.env.AM_INSTALL_DIR = path.resolve(import.meta.dirname, "../..");
  const sid = execFileSync("powershell.exe", ["-NoProfile", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], { encoding: "utf8" }).trim();
  await init({ name: "desk-host", ports: PORTS, permissions: { mode: "test", extra: [{ sid, right: "FullControl" }] } });
  stopServer();
  upstream = http.createServer((_request, response) => response.end("ok"));
  await new Promise((resolve) => upstream.listen(PORTS.app, "127.0.0.1", resolve));
  gateway = await runGateway(undefined, { intervalMs: 60_000 });
  await until(() => readFileSync(paths().publicCert));
}, 240_000);
afterAll(async () => {
  await gateway?.stop();
  upstream?.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test("answers from the network are read carefully: a host needs a name, a port and an address, and nonsense is ignored", () => {
  expect(parseMessage(Buffer.from("not dns at all"))).toEqual([]);
  expect(parseMessage(Buffer.alloc(5))).toEqual([]);
  expect(parseMessage(Buffer.concat([Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]), Buffer.from([0xc0, 0x0c])]))).toEqual([]); // a pointer that points at itself
  expect(question().length).toBeGreaterThan(20);
  const complete = [
    { type: "PTR", name: "_assetmgmt._tcp.local", target: "Asset Management (x)._assetmgmt._tcp.local", instance: "Asset Management (x)" },
    { type: "SRV", name: "Asset Management (x)._assetmgmt._tcp.local", port: 8443, target: "assets-(2).local" },
    { type: "TXT", name: "Asset Management (x)._assetmgmt._tcp.local", text: { host: "abc123", scheme: "https" } },
    { type: "A", name: "assets-(2).local", address: "192.168.1.20" },
  ];
  expect(hostsFrom(complete)).toEqual([{ label: "Asset Management (x)", host: "assets-(2).local", port: 8443, addresses: ["192.168.1.20"], hostId: "abc123", url: "https://assets-(2).local:8443" }]);
  expect(hostsFrom(complete.slice(0, 3))).toEqual([]); // no address
  // a name that could not be a host name, or a privileged port, is not offered to the person
  expect(hostsFrom([complete[0], { ...complete[1], target: "evil.example.com/path.local" }, { ...complete[3], name: "evil.example.com/path.local" }])).toEqual([]);
  expect(hostsFrom([complete[0], { ...complete[1], port: 80 }, complete[3]])).toEqual([]);
  expect(hostsFrom([{ ...complete[0], name: "_other._tcp.local" }, complete[1], complete[3]])).toEqual([]);
});

test("a host on this network is found, and the launcher on the host itself reads where it is", async () => {
  if (!gateway.status().advertised) return void console.warn(`NOT VERIFIED: discovery could not advertise on this machine: ${gateway.status().note}`);
  const hosts = await discover(4000);
  const mine = hosts.find((host) => host.host === "desk-host.local");
  if (!mine) return void console.warn("NOT VERIFIED: the host's advertisement was not heard on this machine (multicast may be blocked).");
  expect(mine).toMatchObject({ port: PORTS.https, url: `https://desk-host.local:${PORTS.https}`, label: "Asset Management (desk-host)" });
  expect(mine.hostId).toMatch(/^[0-9a-f]{6}$/);
  expect(mine.addresses.length).toBeGreaterThan(0);
  // on the host itself: the public folder says where it is and holds the public certificate, nothing secret
  const local = localHost();
  expect(local).toMatchObject({ local: `https://localhost:${PORTS.local}`, named: `https://desk-host.local:${PORTS.https}`, advertised: true });
  expect(readFileSync(local.certificate, "utf8")).toContain("BEGIN CERTIFICATE");
  expect(readFileSync(local.certificate, "utf8")).not.toContain("PRIVATE KEY");
});

test("an address is accepted only if it proves it is the host the certificate belongs to", async () => {
  const authority = readAuthority(paths().publicCert);
  expect(authority.subject).toContain("Asset Management");
  const local = `https://localhost:${PORTS.local}`;
  expect(await until(async () => {
    const checked = await checkHost(local, authority);
    if (!checked.ok) throw new Error(checked.reason);
    return checked;
  })).toEqual({ ok: true });
  // by number as well as by name (its certificate for the number is issued a moment after the proxy starts)
  await until(async () => {
    const byNumber = await checkHost(`https://127.0.0.1:${PORTS.local}`, authority);
    if (!byNumber.ok) throw new Error(byNumber.reason);
  });

  // the same address checked with ANOTHER authority's certificate: it cannot prove itself, and is refused
  const stranger = path.join(dir, "stranger.crt");
  writeFileSync(stranger, tls.rootCertificates[0]);
  const refused = await checkHost(local, readAuthority(stranger));
  expect(refused.ok).toBe(false);
  expect(refused.reason).toContain("could NOT prove");
  // (The proxy presents the certificate for whatever name is asked for, on either port, if it holds one: reaching the
  // host by its local name on the network port still proves it is the host, so that is accepted.)
  // nothing there, not an address, not https
  expect((await checkHost("https://127.0.0.1:9", authority, 2000)).reason).toMatch(/not running Asset Management|Nothing answered/);
  expect((await checkHost("assets", authority)).reason).toContain("not an address");
  expect((await checkHost(`http://localhost:${PORTS.local}`, authority)).reason).toContain("https://");
  // a file that is not a certificate, and a certificate that is not an authority's, are not accepted as one
  writeFileSync(path.join(dir, "notes.crt"), "hello");
  expect(() => readAuthority(path.join(dir, "notes.crt"))).toThrow(/not a certificate/);

  // the chain a host presents is recognised as issued by its authority, and not by another
  const chain = await new Promise((resolve, reject) => {
    const socket = tls.connect({ host: "localhost", port: PORTS.local, servername: "localhost", ca: [authority.pem] }, () => {
      const found = [];
      for (let certificate = socket.getPeerX509Certificate(); certificate && found.length < 5; certificate = certificate.issuerCertificate) {
        found.push(certificate.toString());
        if (certificate.issuerCertificate && certificate.issuerCertificate.fingerprint256 === certificate.fingerprint256) break;
      }
      socket.end();
      resolve(found);
    });
    socket.on("error", reject);
  });
  expect(issuedBy(chain, authority)).toBe(true);
  expect(issuedBy(chain, readAuthority(stranger))).toBe(false);
  expect(issuedBy(["garbage"], authority)).toBe(false);

  // L08: the launcher's window decides every connection by the chosen authority alone
  expect(validateChain(chain, authority, "localhost")).toEqual({ ok: true });
  expect(validateChain(chain, readAuthority(stranger), "localhost").reason).toContain("not issued by this host");
  expect(validateChain(chain, authority, "someone-else.local").reason).toContain("not for this address");
  expect(validateChain(chain, authority, "localhost", Date.now() + 40 * 365 * 86_400_000).reason).toContain("not valid at this time");
  expect(validateChain([tls.rootCertificates[0]], readAuthority(stranger), "localhost").ok).toBe(false); // an authority's own certificate presented as a server's
  expect(validateChain([], authority, "localhost").ok).toBe(false);
  expect(validateChain([...chain, ...chain], authority, "localhost").ok).toBe(false);
});
