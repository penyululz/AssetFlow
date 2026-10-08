/**
 * Backups of a host: the database and the uploaded files, together, in one dated folder.
 *
 * A backup is taken with pg_dump while the application keeps running; it is a consistent picture of the
 * database at one moment. Uploaded files are only ever added, never changed, so copying them after the dump
 * can include a file the dump does not mention yet, never the other way round.
 *
 * Restoring puts a backup into a database that is EMPTY. It refuses to write over a database that holds
 * anything, so a restore can never destroy records by mistake.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { paths, programs, writeJson, type HostConfig } from "./config";
import { databaseUrl, OWNER_ROLE } from "./database";
import type { Secrets } from "./secrets";

export type Manifest = { madeAt: string; database: string; dump: { file: string; bytes: number; sha256: string }; files: { count: number; bytes: number }; migrations: number };

const bin = (name: string) => path.join(programs().pgBin, `${name}.exe`);
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
function measure(folder: string): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  if (!existsSync(folder)) return { count, bytes };
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    count++;
    bytes += statSync(path.join(entry.parentPath, entry.name)).size;
  }
  return { count, bytes };
}

/** Takes a backup into `<data>/backups/<stamp>` (or `target`). Returns where it is and what it holds. */
export async function backup(config: HostConfig, secrets: Secrets, root?: string, target?: string): Promise<{ folder: string; manifest: Manifest }> {
  const where = paths(root);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const folder = target ?? path.join(where.backups, stamp);
  mkdirSync(folder, { recursive: true });
  const dump = path.join(folder, "database.dump");
  // The password goes in the environment of this one child process, never on its command line.
  execFileSync(bin("pg_dump"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", config.database, "-F", "c", "-f", dump], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
  if (existsSync(where.files)) cpSync(where.files, path.join(folder, "files"), { recursive: true });
  const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
  await owner.connect();
  const migrations = Number((await owner.query("select count(*)::int as n from drizzle.__drizzle_migrations").catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n);
  await owner.end();
  const manifest: Manifest = { madeAt: new Date().toISOString(), database: config.database, dump: { file: "database.dump", bytes: statSync(dump).size, sha256: sha256(dump) }, files: measure(path.join(folder, "files")), migrations };
  writeJson(path.join(folder, "manifest.json"), manifest);
  return { folder, manifest };
}

/** Checks that a backup folder is whole: its manifest is there and the dump is the one the manifest describes. */
export function verifyBackup(folder: string): Manifest {
  const manifestFile = path.join(folder, "manifest.json");
  if (!existsSync(manifestFile)) throw new Error("This folder is not a backup: it has no manifest.");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Manifest;
  const dump = path.join(folder, manifest.dump.file);
  if (!existsSync(dump) || statSync(dump).size !== manifest.dump.bytes || sha256(dump) !== manifest.dump.sha256) throw new Error("The backup's database file is missing or is not the one that was backed up.");
  const files = measure(path.join(folder, "files"));
  if (files.count !== manifest.files.count || files.bytes !== manifest.files.bytes) throw new Error("The backup's uploaded files are not all there.");
  return manifest;
}

/**
 * Restores a backup into this host's database, which must hold no records. The database is the host's own
 * (see prepareDatabase): its tables may exist from the migrations, but a host with labs or people in it is refused.
 */
export async function restore(folder: string, config: HostConfig, secrets: Secrets, root?: string): Promise<Manifest> {
  const manifest = verifyBackup(folder);
  const where = paths(root);
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    const exists = await admin.query("select 1 from pg_database where datname = $1", [config.database]);
    if (exists.rowCount) {
      const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
      await owner.connect();
      const held = await owner.query("select (select count(*) from users)::int as users, (select count(*) from labs)::int as labs").catch(() => ({ rows: [{ users: 0, labs: 0 }] }));
      await owner.end();
      if (held.rows[0].users > 0 || held.rows[0].labs > 0) throw new Error("This host already holds records. A backup is only restored into a host that has none: set up a new host and restore into that.");
      await admin.query(`drop database ${config.database} with (force)`);
    }
    await admin.query(`create database ${config.database} owner ${OWNER_ROLE}`);
    await admin.query(`revoke all on database ${config.database} from public`);
    await admin.query(`grant connect on database ${config.database} to labreport_app`);
  } finally {
    await admin.end();
  }
  // Restored as the owner, so every table belongs to the owner and the application's role keeps only the rights it was granted.
  execFileSync(bin("pg_restore"), ["-h", "127.0.0.1", "-p", String(config.ports.database), "-U", OWNER_ROLE, "-d", config.database, "--no-owner", "--exit-on-error", path.join(folder, manifest.dump.file)], { env: { ...process.env, PGPASSWORD: secrets.ownerPassword }, stdio: "ignore", windowsHide: true });
  if (existsSync(path.join(folder, "files"))) cpSync(path.join(folder, "files"), where.files, { recursive: true });
  return manifest;
}
