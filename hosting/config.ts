/**
 * Where a host keeps things, and its settings.
 *
 * Programs live in the installation folder and can be replaced by an update. Everything that belongs to
 * this host (the database, uploaded files, backups, certificates, settings, logs) lives in the data folder,
 * which an update never touches and an uninstall leaves alone.
 *
 * The data folder is divided by who may read what (see acl.ts):
 *   secrets   the database's administrative passwords      administrators and the system only
 *   config    settings, and the application's own password  + the application's service account, read only
 *   state     what the host last found out about its network + the service account, to write
 *   public    addresses and the PUBLIC certificate           everyone on this computer, read only
 *   pgdata    the database                                   + the database's service account
 *   files     uploaded files                                 + the application's service account
 *   caddy     the certificate authority and certificates     + the gateway's service account
 *   backups   backups                                        administrators and the system only
 *   services  the Windows service wrappers                   service accounts may read and run, not change
 *   logs      logs                                           service accounts may write
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type HostConfig = {
  /** A short random label for this installation, used in the certificate authority's name. */
  hostId: string;
  /** The name other devices use, without ".local". */
  name: string;
  /** The name mDNS actually gave this host the last time it advertised (differs from `name` after a collision). */
  advertisedName: string | null;
  ports: { database: number; app: number; https: number; local: number };
  database: string;
  /** False turns off advertising on the network; the host is then reached by the addresses shown on its status screen. */
  discovery: boolean;
};

export const DEFAULT_PORTS = { database: 54329, app: 3100, https: 8443, local: 8444 };

/** The data folder: AM_DATA_DIR if set (tests, unusual installs), otherwise %ProgramData%\AssetManagement. */
export const dataDir = () => process.env.AM_DATA_DIR ?? path.join(process.env.ProgramData ?? "C:\\ProgramData", "AssetManagement");
/** The installation folder: AM_INSTALL_DIR if set, otherwise the folder above this file's own. */
export const installDir = () => process.env.AM_INSTALL_DIR ?? path.resolve(import.meta.dirname, "..");

export function paths(root = dataDir()) {
  return {
    root,
    secretsDir: path.join(root, "secrets"),
    adminSecrets: path.join(root, "secrets", "admin.bin"),
    configDir: path.join(root, "config"),
    config: path.join(root, "config", "host.json"),
    appSecrets: path.join(root, "config", "app.bin"),
    stateDir: path.join(root, "state"),
    status: path.join(root, "state", "status.json"),
    // In the administrators-only folder: a service account cannot create, replace or remove the maintenance lock.
    lock: path.join(root, "secrets", "maintenance.lock"),
    // Exists only while a database cluster is being created: holds the one-time password file initdb reads.
    bootstrapDir: path.join(root, "bootstrap"),
    publicDir: path.join(root, "public"),
    publicInfo: path.join(root, "public", "host.json"),
    publicCert: path.join(root, "public", "asset-management-ca.crt"),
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
  // AM_TOOLS_DIR is for development copies of the project that share one set of tools (the snapshot used for verification).
  const tools = process.env.AM_TOOLS_DIR ?? (existsSync(path.join(root, "runtime")) ? path.join(root, "runtime") : path.join(root, ".tools"));
  return {
    node: path.join(tools, "node", "node.exe"),
    pgBin: path.join(tools, "pgsql", "bin"),
    caddy: path.join(tools, "caddy", "caddy.exe"),
    winsw: path.join(tools, "winsw", "WinSW-x64.exe"),
    next: path.join(root, "node_modules", "next", "dist", "bin", "next"),
    migrations: path.join(root, "drizzle"),
    /** The built host command line. It exists only after `npm run build:host`. */
    hostCli: path.join(root, "host", "cli.mjs"),
    app: root,
  };
}

/** A name that is valid as a DNS label: letters, digits and hyphens. */
export function tidyHostName(name: string): string {
  const label = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return label || "assets";
}

const isPort = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535;

/** Checks settings read from disk. A file that is damaged or was edited into nonsense is refused with a reason, not half-used. */
export function validateConfig(value: unknown): HostConfig {
  const source = (value ?? {}) as Record<string, unknown>;
  const ports = (source.ports ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof source.hostId !== "string" || !/^[0-9a-f]{6}$/.test(source.hostId)) problems.push("hostId");
  if (typeof source.name !== "string" || tidyHostName(source.name) !== source.name) problems.push("name");
  // The name the network granted is kept exactly as granted. After a collision it looks like "assets-(2)".
  if (source.advertisedName !== null && (typeof source.advertisedName !== "string" || !/^[a-z0-9][a-z0-9()-]{0,62}$/.test(source.advertisedName))) problems.push("advertisedName");
  for (const key of ["database", "app", "https", "local"]) if (!isPort(ports[key])) problems.push(`ports.${key}`);
  if (new Set(["database", "app", "https", "local"].map((key) => ports[key])).size !== 4) problems.push("ports (two are the same)");
  if (typeof source.database !== "string" || !/^[a-z][a-z0-9_]{0,50}$/.test(source.database)) problems.push("database");
  if (typeof source.discovery !== "boolean") problems.push("discovery");
  if (problems.length) throw new Error(`This host's settings file is not usable (${problems.join(", ")}). Restore it from a backup of the data folder, or set the host up again.`);
  return {
    hostId: source.hostId as string, name: source.name as string, advertisedName: source.advertisedName as string | null,
    ports: { database: ports.database as number, app: ports.app as number, https: ports.https as number, local: ports.local as number },
    database: source.database as string, discovery: source.discovery as boolean,
  };
}

export function readConfig(root = dataDir()): HostConfig | null {
  const file = paths(root).config;
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("This host's settings file cannot be read. Restore it from a backup of the data folder, or set the host up again.");
  }
  return validateConfig(parsed);
}

/** Written beside its place and renamed, so a half-written file is never read. */
export function writeJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, file);
}
export const writeConfig = (config: HostConfig, root = dataDir()) => writeJson(paths(root).config, validateConfig(config));

/** This computer's own name, as a fallback way to reach it on networks that resolve Windows names. */
export const computerName = () => os.hostname();

/** Refuses a folder that is really a link to somewhere else: permissions set on it would not protect what it points at. */
export function requireRealFolder(folder: string) {
  if (existsSync(folder) && lstatSync(folder).isSymbolicLink()) throw new Error(`${folder} is a link to another place. The data folder and its parts must be real folders.`);
}
