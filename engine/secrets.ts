/**
 * The host's generated passwords, kept with Windows DPAPI or private Linux permissions in two files:
 *
 *   secrets/admin.bin   the database superuser's and the schema owner's passwords. Used by set-up, migration,
 *                       backup and restore. Readable by administrators and the system only.
 *   config/app.bin      the application role's password, the only one the running application needs.
 *                       Also readable by the application's service account.
 *
 * DPAPI's machine scope means a copy of either file is useless on another computer. It does NOT keep a file
 * from another account on this computer: that is what the folder permissions are for. `init` in cli.ts sets them
 * on both folders with acl.ts (inheritance off; this user, SYSTEM and Administrators only) and checks them before
 * any file is written.
 */
import { secretStore } from "./platform";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { paths } from "./config";

export type AdminSecrets = { superPassword: string; ownerPassword: string };
export type AppSecrets = { appPassword: string };
export type Secrets = AdminSecrets & AppSecrets;

export const newSecret = () => randomBytes(24).toString("base64url");

const store = secretStore();

/**
 * Unsealing starts PowerShell, about half a second each time, and one start asks for the same file more than once.
 * This program holds the passwords in memory while it runs anyway. A file that has changed is read again.
 */
const opened = new Map<string, { stamp: string; value: unknown }>();
function open(wanted: { file: string; what: string }[]): object[] {
  const stamps = wanted.map(({ file }) => {
    const found = statSync(file, { throwIfNoEntry: false });
    return found ? [found.ino, found.mtimeMs, found.ctimeMs, found.size].join() : "";
  });
  const missing = wanted.filter(({ file }, index) => !stamps[index] || opened.get(file)?.stamp !== stamps[index]);
  if (missing.length) store.openAll(missing).forEach((value, index) => {
    const { file } = missing[index]!;
    opened.set(file, { stamp: stamps[wanted.indexOf(missing[index]!)]!, value });
  });
  return wanted.map(({ file }) => ({ ...(opened.get(file)!.value as object) }));
}

/** Creates the passwords if this host has none. Existing ones are never replaced. Call only after the folders have been restricted. */
export function createSecrets(root?: string): boolean {
  const where = paths(root);
  if (existsSync(where.adminSecrets) !== existsSync(where.appSecrets)) throw new Error("Only one of this host's two credential files is present. Restore the data folder from a backup; a new one is not made, because the database would no longer accept it.");
  if (existsSync(where.adminSecrets)) return false;
  store.seal(where.adminSecrets, { superPassword: newSecret(), ownerPassword: newSecret() } satisfies AdminSecrets);
  store.seal(where.appSecrets, { appPassword: newSecret() } satisfies AppSecrets);
  return true;
}

const admin = (root?: string) => ({ file: paths(root).adminSecrets, what: "its administrative credentials" });
const application = (root?: string) => ({ file: paths(root).appSecrets, what: "the application's credentials" });
export const loadAdminSecrets = (root?: string) => open([admin(root)])[0] as AdminSecrets;
export const loadAppSecrets = (root?: string) => open([application(root)])[0] as AppSecrets;
export const loadSecrets = (root?: string) => Object.assign({}, ...open([admin(root), application(root)])) as Secrets;
