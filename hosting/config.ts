/**
 * Where a host keeps things, and its settings.
 *
 * Programs live in the installation folder and can be replaced by an update. Everything that belongs to
 * this host (the database, uploaded files, backups, certificates, settings, logs) lives in the data folder,
 * which an update never touches and an uninstall leaves alone.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type HostConfig = {
  /** A short random label for this installation, used in the certificate authority's name. */
  hostId: string;
  /** The name other devices use, without ".local". It can change if another device already has it. */
  name: string;
  /** The name mDNS actually gave this host (may differ from `name` after a collision). */
  advertisedName: string | null;
  ports: { database: number; app: number; https: number; local: number; proxyAdmin: number };
  database: string;
  /** False turns off advertising on the network; the host is then reached by the addresses shown on its status screen. */
  discovery: boolean;
};

export const DEFAULT_PORTS = { database: 54329, app: 3100, https: 8443, local: 8444, proxyAdmin: 2019 };

/** The data folder: AM_DATA_DIR if set (tests, unusual installs), otherwise %ProgramData%\AssetManagement. */
export const dataDir = () => process.env.AM_DATA_DIR ?? path.join(process.env.ProgramData ?? "C:\\ProgramData", "AssetManagement");
/** The installation folder: AM_INSTALL_DIR if set, otherwise the folder above this file's own. */
export const installDir = () => process.env.AM_INSTALL_DIR ?? path.resolve(import.meta.dirname, "..");

export function paths(root = dataDir()) {
  return {
    root,
    config: path.join(root, "config", "host.json"),
    secrets: path.join(root, "config", "secrets.bin"),
    status: path.join(root, "config", "status.json"),
    pgdata: path.join(root, "pgdata"),
    files: path.join(root, "files"),
    backups: path.join(root, "backups"),
    caddy: path.join(root, "caddy"),
    caddyfile: path.join(root, "caddy", "Caddyfile"),
    rootCert: path.join(root, "caddy", "storage", "pki", "authorities", "local", "root.crt"),
    logs: path.join(root, "logs"),
    services: path.join(root, "services"),
  };
}

/** The programs this host runs. In a development checkout they are under .tools; in an installation, under runtime. */
export function programs(root = installDir()) {
  const tools = existsSync(path.join(root, "runtime")) ? path.join(root, "runtime") : path.join(root, ".tools");
  return {
    node: path.join(tools, "node", "node.exe"),
    pgBin: path.join(tools, "pgsql", "bin"),
    caddy: path.join(tools, "caddy", "caddy.exe"),
    winsw: path.join(tools, "winsw", "WinSW-x64.exe"),
    next: path.join(root, "node_modules", "next", "dist", "bin", "next"),
    migrations: path.join(root, "drizzle"),
    app: root,
  };
}

/** A name that is valid as a DNS label: letters, digits and hyphens. */
export function tidyHostName(name: string): string {
  const label = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return label || "assets";
}

export function readConfig(root = dataDir()): HostConfig | null {
  const file = paths(root).config;
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as HostConfig) : null;
}

/** Written beside its place and renamed, so a half-written settings file is never read. */
export function writeJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, file);
}
export const writeConfig = (config: HostConfig, root = dataDir()) => writeJson(paths(root).config, config);

/** This computer's own name, as a fallback way to reach it on networks that resolve Windows names. */
export const computerName = () => os.hostname();
