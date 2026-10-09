/**
 * The gateway: the HTTPS front door, kept right as the network changes, and advertised so devices can find it.
 *
 * One long-running process does three things:
 *  1. Runs the proxy (Caddy) as its own child. The proxy has no control port; when its configuration must
 *     change, this process rewrites the file and restarts its child. Nothing else on the computer can.
 *  2. Watches this computer's network addresses. When they change, the configuration is rewritten for the
 *     new addresses and the proxy restarted. The certificate authority is not touched, so devices that
 *     trusted it still do.
 *  3. Advertises the host with mDNS / DNS-SD as "<name>.local". The name the network actually granted is read
 *     back after every advertisement (another device may already have the one asked for), recorded, shown,
 *     and given a certificate.
 *
 * This is local discovery only. Nothing is registered anywhere on the Internet. On a network that blocks
 * multicast or isolates clients, advertising reaches nobody; the addresses on the status screen still work.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { getResponder, type CiaoService, type Responder } from "@homebridge/ciao";
import { paths, programs, readConfig, writeConfig, writeJson, type HostConfig } from "./config";
import { addressesOf, lanAddresses, writeCaddyfile } from "./proxy";

export const SERVICE_TYPE = "assetmgmt";

export type Status = { at: string; addresses: ReturnType<typeof addressesOf>; lan: string[]; advertised: boolean; advertisedName: string | null; proxy: "running" | "stopped" | "failed"; note: string | null };

export type GatewayOptions = {
  intervalMs?: number;
  /** The LAN addresses, for tests. */
  interfaces?: () => string[];
  /** False runs without the proxy child (tests of advertising alone). */
  proxy?: boolean;
};

export async function runGateway(root?: string, options: GatewayOptions = {}): Promise<{ stop: () => Promise<void>; status: () => Status; settled: () => Promise<void> }> {
  let config: HostConfig | null = readConfig(root);
  if (!config) throw new Error("This host has not been set up.");
  const where = paths(root);
  const read = options.interfaces ?? (() => lanAddresses());
  let lan = read();
  let responder: Responder | null = null;
  let service: CiaoService | null = null;
  let advertised = false;
  let proxy: ChildProcess | null = null;
  /** Settles when the present proxy child has gone, however that came about (it exited, or it never started). */
  let proxyClosed: Promise<void> = Promise.resolve();
  /** Proxy children this gateway has itself asked to stop. */
  const retiring = new WeakSet<ChildProcess>();
  let proxyState: Status["proxy"] = "stopped";
  let stopping = false;
  let note: string | null = config.discovery ? null : "Advertising on the network is turned off for this host.";
  let last: Status;

  const record = () => {
    last = { at: new Date().toISOString(), addresses: addressesOf(config!, lan), lan, advertised, advertisedName: config!.advertisedName, proxy: proxyState, note };
    writeJson(where.status, last);
    // What any program on this computer may know: where the host is, and the public certificate of its authority.
    writeJson(where.publicInfo, { name: config!.advertisedName ?? config!.name, hostId: config!.hostId, addresses: last.addresses, advertised, at: last.at });
    if (existsSync(where.rootCert)) copyFileSync(where.rootCert, where.publicCert);
  };

  /** Stops the proxy child, if any, and waits for it to be gone. */
  const stopProxy = async () => {
    const child = proxy;
    if (!child) return;
    retiring.add(child); // its going is asked for, not a fault
    if (child.pid !== undefined && child.exitCode === null) child.kill(); // only a child that really started and is still there
    // Waited for, with a limit. If it has not gone by then it still holds the ports, so it is NOT treated as
    // stopped and no replacement is started: the gateway ends, and the Windows service starts a clean one.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = await Promise.race([proxyClosed.then(() => true), new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), 15_000)))]);
    clearTimeout(timer);
    if (!gone) {
      proxyState = "failed";
      note = "The HTTPS service did not stop when asked, so it could not be restarted with the new settings. The gateway is restarting.";
      record();
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 200).unref();
      throw new Error("The proxy did not stop.");
    }
    proxy = null;
  };
  /** Rewrites the configuration for the present name and addresses and starts a proxy on it. The outcome is kept, never assumed. */
  const applyNetwork = async () => {
    writeCaddyfile(config!, lan, root);
    if (options.proxy === false) return;
    await stopProxy();
    if (stopping) return;
    const child = spawn(programs().caddy, ["run", "--config", where.caddyfile, "--adapter", "caddyfile"], { stdio: "ignore", windowsHide: true, env: { ...process.env, XDG_DATA_HOME: where.caddy, XDG_CONFIG_HOME: where.caddy } });
    proxy = child;
    // "close" follows both a normal exit and a failure to start; "exit" alone does not follow a failed start.
    // "close" is the one event that says the child is gone. A child that never started is gone too.
    proxyClosed = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => {
        if (child.pid === undefined) resolve();
      });
    });
    proxyState = "failed";
    // Known to have started, or known not to have, before anything is recorded about it.
    const started = new Promise<void>((resolve) => {
      child.once("spawn", () => {
        if (proxy === child) proxyState = "running";
        resolve();
      });
      child.once("error", () => resolve());
    });
    child.once("error", (error) => {
      // The proxy could not be started at all. A gateway without its proxy serves nobody, so this process ends
      // and the Windows service starts it again, rather than sitting there looking healthy.
      if (proxy !== child || stopping || retiring.has(child)) return;
      proxyState = "failed";
      note = `The HTTPS service could not be started (${error.message}). It is being tried again.`;
      try {
        record();
      } finally {
        process.exitCode = 1;
        setTimeout(() => process.exit(1), 200).unref();
      }
    });
    child.once("exit", (code) => {
      // It stopped by itself: this process ends too, so that the Windows service is restarted and tries again.
      if (proxy !== child || stopping || retiring.has(child)) return;
      proxyState = "failed";
      note = `The HTTPS service stopped unexpectedly (code ${code}). It is being restarted.`;
      record();
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 200).unref();
    });
    await started;
  };

  const advertise = async () => {
    if (!config!.discovery) return;
    if (lan.length === 0) {
      note = "This computer is not connected to a network, so other devices cannot reach it. It is still available on this computer.";
      advertised = false;
      return;
    }
    try {
      responder ??= getResponder();
      if (!service) {
        service = responder.createService({
          name: `Asset Management (${config!.name})`,
          type: SERVICE_TYPE,
          port: config!.ports.https,
          hostname: config!.name,
          // What a connection tool needs to tell hosts apart and to open the right address. No secret is advertised.
          txt: { host: config!.hostId, path: "/", scheme: "https" },
        });
        // The display name may be changed by the network too; nothing depends on it, but the library expects a listener.
        service.on("name-change", () => undefined);
        service.on("hostname-change", () => undefined); // the granted hostname is read back after advertising, below
      }
      await service.advertise();
      advertised = true;
      // The name asked for is not always the name given. What the network granted this time is the truth, whether
      // it differs because of a collision now or is back to the original after an earlier collision has gone.
      const actual = service.getHostname().replace(/\.local\.?$/i, "");
      note = actual === config!.name ? null : `Another device on this network is already called ${config!.name}.local, so this host is ${actual}.local here.`;
      if (config!.advertisedName !== actual) {
        config = { ...config!, advertisedName: actual };
        // Kept for this run. Saving it is tried, but as a service the gateway may only read the host's settings
        // (found on a real host: the save was refused and advertising was wrongly reported as failed). Nothing
        // depends on it being saved: the network is asked again at every start.
        try {
          writeConfig(config, root);
        } catch {
          // not saved; still in use
        }
        await applyNetwork(); // a certificate for the name actually in use
      }
    } catch (error) {
      advertised = false;
      note = `Advertising on the network failed (${(error as Error).message}). Other devices can still use the addresses shown.`;
    }
  };

  // One change is handled at a time, in order: a second change waits for the first to finish.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (work: () => Promise<void>) => (queue = queue.then(work).catch((error: unknown) => void (note = `The network could not be followed: ${(error as Error).message}`)).then(record));

  await enqueue(async () => {
    await applyNetwork();
    await advertise();
  });

  // Addresses are compared every few seconds: Node has no event for a network change on Windows.
  const timer = setInterval(() => {
    const now = read();
    if (now.join(",") === lan.join(",")) return;
    void enqueue(async () => {
      lan = now;
      await applyNetwork();
      // The advertisement carries addresses, so it is withdrawn and made again for the new ones.
      if (service && advertised) await service.end().catch(() => undefined);
      advertised = false;
      await advertise();
    });
  }, options.intervalMs ?? 5000);

  return {
    status: () => last,
    settled: () => queue,
    async stop() {
      stopping = true;
      clearInterval(timer);
      await queue;
      if (service) await service.destroy().catch(() => undefined);
      if (responder) await responder.shutdown().catch(() => undefined);
      await stopProxy();
      proxyState = "stopped";
    },
  };
}
