/**
 * Keeps the host reachable as the network changes, and lets other devices find it.
 *
 * Two jobs, in one long-running process:
 *  1. Watch this computer's network addresses. When they change (Wi-Fi joined, cable unplugged, a new
 *     address from the router), rewrite the proxy's configuration for the new addresses and tell the proxy
 *     to take it up. The certificate authority is not touched, so devices that trusted it still do.
 *  2. Advertise the host on the local network with mDNS / DNS-SD as "<name>.local", so another device can
 *     open https://<name>.local:<port> without knowing an address. If another device already has the name,
 *     the network gives this host a different one; that actual name is recorded and shown, and the proxy is
 *     given a certificate for it.
 *
 * This is local discovery only. Nothing is registered anywhere on the Internet. On a network that blocks
 * multicast or isolates clients, advertising reaches nobody; the addresses on the status screen still work.
 */
import { getResponder, type CiaoService, type Responder } from "@homebridge/ciao";
import { paths, readConfig, writeConfig, writeJson, type HostConfig } from "./config";
import { addressesOf, lanAddresses, reloadProxy, writeCaddyfile } from "./proxy";

export const SERVICE_TYPE = "assetmgmt";

export type Status = { at: string; addresses: ReturnType<typeof addressesOf>; lan: string[]; advertised: boolean; advertisedName: string | null; note: string | null };

function record(config: HostConfig, lan: string[], advertised: boolean, note: string | null, root?: string) {
  const status: Status = { at: new Date().toISOString(), addresses: addressesOf(config, lan), lan, advertised, advertisedName: config.advertisedName, note };
  writeJson(paths(root).status, status);
  return status;
}

/** Brings the proxy's configuration in line with the current addresses and name. */
export function applyNetwork(config: HostConfig, lan = lanAddresses(), root?: string) {
  writeCaddyfile(config, lan, root);
  reloadProxy(config, root);
}

export async function runDiscovery(root?: string, options: { intervalMs?: number; interfaces?: () => string[] } = {}): Promise<{ stop: () => Promise<void>; status: () => Status }> {
  let config = readConfig(root);
  if (!config) throw new Error("This host has not been set up.");
  const read = options.interfaces ?? (() => lanAddresses());
  let lan = read();
  let responder: Responder | null = null;
  let service: CiaoService | null = null;
  let advertised = false;
  let note: string | null = config.discovery ? null : "Advertising on the network is turned off for this host.";
  let last = record(config, lan, advertised, note, root);
  applyNetwork(config, lan, root);

  const publish = async () => {
    if (!config!.discovery) return;
    if (lan.length === 0) {
      note = "This computer is not connected to a network, so other devices cannot reach it. It is still available on this computer.";
      advertised = false;
      return;
    }
    try {
      responder ??= getResponder();
      service ??= responder.createService({
        name: `Asset Management (${config!.name})`,
        type: SERVICE_TYPE,
        port: config!.ports.https,
        hostname: config!.name,
        // What a connection tool needs to tell hosts apart and to open the right address. No secret is advertised.
        txt: { host: config!.hostId, path: "/", scheme: "https" },
      });
      // Another device on the network already uses the name: the name this host was given instead is the true one.
      service.on("hostname-change", (hostname: string) => {
        const actual = hostname.replace(/\.local\.?$/i, "");
        config = { ...config!, advertisedName: actual };
        writeConfig(config, root);
        note = actual === config.name ? null : `Another device on this network is already called ${config.name}.local, so this host is ${actual}.local here.`;
        applyNetwork(config, lan, root);
        last = record(config, lan, advertised, note, root);
      });
      await service.advertise();
      advertised = true;
      if (!config!.advertisedName) {
        config = { ...config!, advertisedName: config!.name };
        writeConfig(config, root);
      }
      note = config!.advertisedName && config!.advertisedName !== config!.name ? note : null;
    } catch (error) {
      advertised = false;
      note = `Advertising on the network failed (${(error as Error).message}). Other devices can still use the addresses shown.`;
    }
  };
  await publish();
  last = record(config, lan, advertised, note, root);

  // Addresses are compared every few seconds: Node has no event for a network change on Windows.
  const timer = setInterval(() => {
    const now = read();
    if (now.join(",") === lan.join(",")) return;
    lan = now;
    applyNetwork(config!, lan, root);
    void (async () => {
      // The advertisement carries addresses, so it is withdrawn and made again for the new ones.
      if (service && advertised) await service.end().catch(() => undefined);
      advertised = false;
      await publish();
      last = record(config!, lan, advertised, note, root);
    })();
  }, options.intervalMs ?? 5000);

  return {
    status: () => last,
    async stop() {
      clearInterval(timer);
      if (service) await service.destroy().catch(() => undefined);
      if (responder) await responder.shutdown().catch(() => undefined);
    },
  };
}
