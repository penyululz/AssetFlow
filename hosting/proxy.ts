/**
 * The HTTPS front door (Caddy) and the addresses a host can be reached at.
 *
 * Caddy is the only program that listens on the network. It serves:
 *  - https://localhost:<local>      bound to this computer only; never changes, whatever the network does;
 *  - https://<name>.local:<https>   and every current LAN address, for the other devices.
 * Certificates come from a private certificate authority that Caddy creates once and keeps in the data
 * folder, so the authority (and the trust other devices have given it) survives restarts, updates and
 * changes of network. The application and the database listen on 127.0.0.1 only.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { computerName, paths, programs, type HostConfig } from "./config";

/** The IPv4 addresses other devices on a LAN could use: not loopback, not link-local, not a virtual adapter that is down. */
export function lanAddresses(interfaces = os.networkInterfaces()): string[] {
  const found: string[] = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || entry.address.startsWith("169.254.")) continue;
      found.push(entry.address);
    }
  }
  return [...new Set(found)].sort();
}

export type Addresses = { local: string; named: string; byName: string; byAddress: string[] };
export function addressesOf(config: HostConfig, lan = lanAddresses()): Addresses {
  const name = config.advertisedName ?? config.name;
  return {
    local: `https://localhost:${config.ports.local}`,
    named: `https://${name}.local:${config.ports.https}`,
    byName: `https://${computerName().toLowerCase()}:${config.ports.https}`,
    byAddress: lan.map((address) => `https://${address}:${config.ports.https}`),
  };
}

const quoted = (value: string) => `"${value.replace(/\\/g, "/").replace(/"/g, "")}"`;

/** The Caddy configuration for these settings and these LAN addresses. Pure: the same inputs give the same text. */
export function caddyfile(config: HostConfig, lan: string[], root?: string): string {
  const where = paths(root);
  const addresses = addressesOf(config, lan);
  const sites = [addresses.named, addresses.byName, ...addresses.byAddress].map((url) => url.replace(/^https:\/\//, "https://")).join(", ");
  const upstream = `127.0.0.1:${config.ports.app}`;
  const site = `	tls internal
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy ${upstream} {
		# The application decides who a request is from by these; nothing a client sends in their place is passed on.
		header_up X-Forwarded-For {remote_host}
	}`;
  return `# Written by Asset Management. Do not edit: it is rewritten whenever the network changes.
{
	admin 127.0.0.1:${config.ports.proxyAdmin}
	storage file_system ${quoted(path.join(where.caddy, "storage"))}
	# The private certificate authority is trusted device by device, on purpose; nothing is installed silently.
	skip_install_trust
	auto_https disable_redirects
	pki {
		ca local {
			name "Asset Management ${config.hostId} Local Authority"
		}
	}
	log {
		output file ${quoted(path.join(where.logs, "proxy.log"))} {
			roll_size 5MiB
			roll_keep 5
		}
	}
}

# This computer only. Used by the launcher; it works with no network at all.
https://localhost:${config.ports.local}, https://127.0.0.1:${config.ports.local} {
	bind 127.0.0.1
${site}
}

# Other devices on the same network.
${sites} {
${site}
}
`;
}

export function writeCaddyfile(config: HostConfig, lan = lanAddresses(), root?: string): string {
  const where = paths(root);
  mkdirSync(where.caddy, { recursive: true });
  mkdirSync(where.logs, { recursive: true });
  const text = caddyfile(config, lan, root);
  writeFileSync(where.caddyfile, text);
  return text;
}

/** Tells a running Caddy to take up the configuration file as it is now. Certificates and the authority are kept. */
export function reloadProxy(config: HostConfig, root?: string): boolean {
  try {
    execFileSync(programs().caddy, ["reload", "--config", paths(root).caddyfile, "--adapter", "caddyfile", "--address", `127.0.0.1:${config.ports.proxyAdmin}`], { windowsHide: true, stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false; // not running yet: it reads the file when it starts
  }
}
