/**
 * Where the program keeps things, and its settings.
 *
 * The programs live in the installation folder and are replaced by an update. Everything that belongs to the
 * person using it lives in the data folder, in their own Windows profile (%LOCALAPPDATA%\AssetManagement),
 * which an update never touches and an uninstall leaves alone:
 *
 *   secrets   the database's administrative passwords, and the maintenance lock
 *   config    settings, and the application's own database password
 *   pgdata    the database
 *   files     uploaded files (photos and documents attached to records)
 *   backups   backups made without choosing a place
 *   logs      logs
 *
 * Passwords are generated on the computer, never shown, and stored encrypted by Windows (DPAPI).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type Settings = {
  /** A short random label for this data folder. */
  id: string;
  /** The two ports the engine uses, on this computer only (127.0.0.1): its database and the application. */
  ports: { database: number; app: number };
  /** The name of the database inside the cluster. */
  database: string;
};

export const DEFAULT_PORTS = { database: 54329, app: 3100 };

/** The data folder: AM_DATA_DIR if set (tests), otherwise %LOCALAPPDATA%\AssetManagement, in the person's own profile. */
export const dataDir = () => process.env.AM_DATA_DIR ?? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "AssetManagement");
/** The installation folder: AM_INSTALL_DIR if set, otherwise the folder above this file's own. */
export const installDir = () => process.env.AM_INSTALL_DIR ?? path.resolve(import.meta.dirname, "..");

export function paths(root = dataDir()) {
  return {
    root,
    secretsDir: path.join(root, "secrets"),
    adminSecrets: path.join(root, "secrets", "admin.bin"),
    configDir: path.join(root, "config"),
    config: path.join(root, "config", "settings.json"),
    appSecrets: path.join(root, "config", "app.bin"),
    stateDir: path.join(root, "state"),
    lock: path.join(root, "secrets", "maintenance.lock"),
    // Exists only while a database cluster is being created: holds the one-time password file initdb reads.
    bootstrapDir: path.join(root, "bootstrap"),
    pgdata: path.join(root, "pgdata"),
    files: path.join(root, "files"),
    backups: path.join(root, "backups"),
    logs: path.join(root, "logs"),
  };
}

/** The programs the engine runs. In a development checkout they are under .tools; in an installation, under runtime. */
export function programs(root = installDir()) {
  // AM_TOOLS_DIR is for development copies of the project that share one set of tools (the snapshot used for verification).
  const tools = process.env.AM_TOOLS_DIR ?? (existsSync(path.join(root, "runtime")) ? path.join(root, "runtime") : path.join(root, ".tools"));
  return {
    node: path.join(tools, "node", "node.exe"),
    pgBin: path.join(tools, "pgsql", "bin"),
    next: path.join(root, "node_modules", "next", "dist", "bin", "next"),
    migrations: path.join(root, "drizzle"),
    /** The built engine. It exists only after `npm run build:engine`. */
    engineCli: path.join(root, "engine-dist", "cli.mjs"),
    app: root,
  };
}

const isPort = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535;

/** Checks settings read from disk. A file that is damaged or was edited into nonsense is refused with a reason, not half-used. */
export function validateSettings(value: unknown): Settings {
  const source = (value ?? {}) as Record<string, unknown>;
  const ports = (source.ports ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof source.id !== "string" || !/^[0-9a-f]{6}$/.test(source.id)) problems.push("id");
  for (const key of ["database", "app"]) if (!isPort(ports[key])) problems.push(`ports.${key}`);
  if (ports.database === ports.app) problems.push("ports (the two are the same)");
  if (typeof source.database !== "string" || !/^[a-z][a-z0-9_]{0,50}$/.test(source.database)) problems.push("database");
  if (problems.length) throw new Error(`The settings file is not usable (${problems.join(", ")}). Restore it from a backup of the data folder, or start with a new data folder.`);
  return { id: source.id as string, ports: { database: ports.database as number, app: ports.app as number }, database: source.database as string };
}

export function readSettings(root = dataDir()): Settings | null {
  const file = paths(root).config;
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("The settings file cannot be read. Restore it from a backup of the data folder, or start with a new data folder.");
  }
  return validateSettings(parsed);
}

/** Written beside its place and renamed, so a half-written file is never read. */
export function writeJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, file);
}
export const writeSettings = (settings: Settings, root = dataDir()) => writeJson(paths(root).config, validateSettings(settings));

/** Refuses a data folder that is really a link to somewhere else: what is kept in it would not be where it seems. */
export function requireRealFolder(folder: string) {
  if (existsSync(folder) && lstatSync(folder).isSymbolicLink()) throw new Error(`${folder} is a link to another place. The data folder must be a real folder.`);
}
