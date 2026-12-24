import { extensionPending } from "../lib/db/compatibility";
/**
 * Guards a database before its migrations run.
 *
 * M1: when migrations are pending on a workspace that holds records, a backup is made first, in the existing backup
 *     format (manifest version 2), and checked. It is named after the two versions, as "pre-upgrade 3.3.0 to 3.4.0
 *     <time>", in the backups folder, where automatic trimming never looks. If it cannot be made, nothing is migrated.
 * M2: a database with more migrations than this program knows was made by a newer program. It is refused, untouched.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { backup } from "./backup";
import { paths, programs, type Settings } from "./config";
import { databaseUrl, OWNER_ROLE } from "./database";
import type { AdminSecrets } from "./secrets";

/** How many migrations each release shipped with: names the versions in a pre-upgrade backup. */
const RELEASES: { version: string; migrations: number }[] = [
  { version: "3.2.0", migrations: 34 },
  { version: "3.3.0", migrations: 40 },
  { version: "3.4.0", migrations: 49 },
  { version: "3.5.0", migrations: 49 }, // no schema change: a database of 3.4.0 opens as it is
];
/** The release a database with this many migrations belongs to. */
export function versionAt(migrations: number): string {
  const release = RELEASES.filter((entry) => entry.migrations <= migrations).at(-1);
  return release?.version ?? `with ${migrations} changes`;
}

export const knownMigrations = () => (JSON.parse(readFileSync(path.join(programs().migrations, "meta", "_journal.json"), "utf8")).entries as unknown[]).length;

/** Applied migrations, or null for a database nothing has been migrated into yet. */
async function appliedMigrations(owner: pg.Client): Promise<number | null> {
  const table = (await owner.query("select to_regclass('drizzle.__drizzle_migrations')::text as t")).rows[0].t as string | null;
  if (!table) return null;
  return Number((await owner.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n);
}

async function holdsRecords(owner: pg.Client): Promise<boolean> {
  const tables = (await owner.query("select to_regclass('public.labs')::text as labs, to_regclass('public.items')::text as items")).rows[0];
  if (!tables.labs || !tables.items) return false;
  return (await owner.query("select exists (select 1 from labs) or exists (select 1 from items) as found")).rows[0].found as boolean;
}

/**
 * Runs before `migrate`, as part of set-up, so under set-up's maintenance lock. Returns the backup it made, if any.
 * Throws, with nothing changed, for a newer database or a backup that could not be made.
 */
export async function upgradeGuard(config: Settings, secrets: AdminSecrets, root?: string, options: { backup?: boolean } = {}): Promise<{ backupFolder: string | null; pending: number }> {
  const known = knownMigrations();
  const owner = new pg.Client({ connectionString: databaseUrl(OWNER_ROLE, secrets.ownerPassword, config) });
  await owner.connect();
  let applied: number | null;
  let records: boolean;
  let extra: number;
  try {
    extra = await extensionPending(owner);
    applied = await appliedMigrations(owner);
    records = applied !== null && (await holdsRecords(owner));
  } finally {
    await owner.end();
  }
  if (applied === null || (applied === known && !extra)) return { backupFolder: null, pending: applied === null ? known + extra : 0 };
  if (applied > known) {
    throw new Error(
      `This database was made by a newer version of AssetFlow (it has ${applied} schema changes; this version knows ${known}). ` +
        `Nothing was changed. Install the newer version again, or restore the backup made before the upgrade: a folder named "pre-upgrade …" in ${paths(root).backups}.`,
    );
  }
  // M3: the pending changes are on the record before they run (prepareDatabase records how they ended).
  console.log(`[upgrade] ${known - applied + extra} schema changes to apply (from ${applied} to ${known}).`);
  if (!records || options.backup === false) return { backupFolder: null, pending: known - applied + extra };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const target = path.join(paths(root).backups, `pre-upgrade ${versionAt(applied)} to ${versionAt(known)} ${stamp}`);
  try {
    const made = await backup(config, secrets, root, target, "manual", { lockHeld: true });
    return { backupFolder: made.folder, pending: known - applied + extra };
  } catch (error) {
    throw new Error(`The records could not be backed up before the upgrade, so nothing was changed. ${(error as Error).message}`);
  }
}
